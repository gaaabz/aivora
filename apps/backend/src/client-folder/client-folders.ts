import { mkdir, rm } from "node:fs/promises"
import { basename, join } from "node:path"
import type { Client, ClientFolderPlace, ClientFolderStatus } from "@aivora/contracts"
import type { ClientsStore } from "../clients/clients-store.ts"
import { readRecord, setRecordAside, writeRecord } from "../database.ts"
import type { LibraryStore } from "../library/library-store.ts"
import { findMedia } from "../library/media-files.ts"
import type { LotesStore } from "../lotes/lotes-store.ts"
import { isRecord, log } from "../stored-file.ts"
import {
  clientGroups,
  type FolderGroup,
  type FolderItem,
  groupName,
  looseTextKey,
  SUBFOLDERS,
} from "./client-items.ts"
import {
  FolderError,
  findInside,
  folderError,
  isUntouched,
  newSubfolder,
  openRoot,
  placeFile,
  replaceFile,
  subfolder,
  writeTemporary,
} from "./folder-files.ts"

const SETTLE_MS = 500
const RETRY_MS = 60_000

interface KeptFile {
  readonly path: string
  readonly version: string
  readonly hash: string
}

interface Kept {
  folder?: string
  create?: string
  homes: Record<string, string>
  files: Record<string, KeptFile>
}

export interface ClientFoldersOptions {
  readonly dir: string
  readonly clients: Pick<ClientsStore, "list" | "giveFolder">
  readonly lotes: Pick<LotesStore, "list">
  readonly library: Pick<LibraryStore, "list">
  readonly settleMs?: number
  readonly retryMs?: number
}

export class ClientFolders {
  readonly #options: ClientFoldersOptions
  readonly #waiting = new Set<string>()
  readonly #problems = new Map<string, FolderError>()
  readonly #closing = new AbortController()
  #current: string | undefined
  #work: Promise<void> | undefined
  #settle: ReturnType<typeof setTimeout> | undefined
  #retry: ReturnType<typeof setTimeout> | undefined

  constructor(options: ClientFoldersOptions) {
    this.#options = options
  }

  start(): void {
    for (const { id } of this.#options.clients.list()) this.changed(id)
  }

  changed(clientId: string): void {
    if (this.#closing.signal.aborted) return
    this.#waiting.add(clientId)
    clearTimeout(this.#settle)
    this.#settle = setTimeout(() => this.#run(), this.#options.settleMs ?? SETTLE_MS)
  }

  accept({ id, folder: target }: Client, create: boolean): void {
    const { homes, files, folder } = this.#read(id) ?? { homes: {}, files: {} }
    this.#write(id, {
      homes,
      files,
      ...(folder === undefined ? {} : { folder }),
      ...(create && target !== undefined ? { create: target } : {}),
    })
    this.changed(id)
  }

  fill(clientId: string): void {
    const client = this.#client(clientId)
    if (client?.folder === undefined) {
      this.accept(this.#options.clients.giveFolder(clientId), true)
    } else this.accept(client, false)
  }

  async status(clientId: string): Promise<ClientFolderStatus | undefined> {
    const client = this.#client(clientId)
    if (client === undefined) return undefined
    const { folder } = client
    if (folder !== undefined && this.#read(clientId) !== undefined) {
      const notice = this.#problems.get(clientId)?.message
      return {
        state: "on",
        folder,
        pending: this.#waiting.has(clientId) || this.#current === clientId,
        ...(notice === undefined ? {} : { notice }),
      }
    }
    let files = 0
    let bytes = 0
    for (const { source } of this.#groups(clientId).flatMap(({ items }) => items)) {
      const size =
        "text" in source
          ? Buffer.byteLength(source.text)
          : (await findMedia(this.#options.dir, source.media))?.size
      if (size === undefined) continue
      files += 1
      bytes += size
    }
    return { state: "offer", ...(folder === undefined ? {} : { folder }), files, bytes }
  }

  async locate(clientId: string, pieceId?: string): Promise<ClientFolderPlace | undefined> {
    const folder = this.#client(clientId)?.folder
    if (folder === undefined) return undefined
    const kept = this.#read(clientId)
    let root: string
    try {
      root = await openRoot(folder, this.#options.dir)
    } catch (error) {
      if (kept !== undefined) this.changed(clientId)
      throw folderError(error)
    }
    if (kept === undefined || pieceId === undefined || kept.folder !== folder) {
      return { path: root, isFile: false }
    }
    const home = kept.homes[pieceId]
    const text = kept.files[looseTextKey(pieceId)]?.path
    for (const path of [home, text]) {
      const found = path === undefined ? undefined : await findInside(root, path)
      if (found !== undefined) return { path: found, isFile: path !== home }
    }
    return { path: root, isFile: false }
  }

  async close(): Promise<void> {
    this.#closing.abort()
    clearTimeout(this.#settle)
    clearTimeout(this.#retry)
    await this.#work
  }

  #client(clientId: string): Client | undefined {
    return this.#options.clients.list().find(({ id }) => id === clientId)
  }

  #groups(clientId: string): readonly FolderGroup[] {
    const { lotes, library } = this.#options
    return clientGroups(
      lotes.list().pieces.filter((piece) => piece.clientId === clientId),
      library.list(clientId),
    )
  }

  #run(): void {
    this.#work ??= this.#drain().finally(() => {
      this.#work = undefined
      clearTimeout(this.#retry)
      if (this.#closing.signal.aborted) return
      if (this.#waiting.size > 0) this.#run()
      if (this.#problems.size === 0) return
      this.#retry = setTimeout(() => {
        for (const id of this.#problems.keys()) this.changed(id)
      }, this.#options.retryMs ?? RETRY_MS)
    })
  }

  async #drain(): Promise<void> {
    for (const id of this.#waiting) {
      if (this.#closing.signal.aborted) return
      this.#waiting.delete(id)
      this.#current = id
      try {
        await this.#sync(id)
        this.#problems.delete(id)
      } catch (error) {
        if (this.#closing.signal.aborted) return
        const failure = folderError(error)
        if (this.#problems.get(id)?.problem !== failure.problem) {
          log(`the folder of the client ${id} is waiting (${failure.problem})`)
        }
        this.#problems.set(id, failure)
      } finally {
        this.#current = undefined
      }
    }
  }

  async #sync(clientId: string): Promise<void> {
    const folder = this.#client(clientId)?.folder
    const kept = folder === undefined ? undefined : this.#read(clientId)
    if (folder === undefined || kept === undefined) return
    const root = await this.#prepare(clientId, folder, kept)
    const temporary = join(root, `.aivora-${clientId}.tmp`)
    let skipped: FolderError | undefined
    try {
      for (const group of this.#groups(clientId)) {
        for (const item of group.items) {
          this.#closing.signal.throwIfAborted()
          if (kept.files[item.key]?.version === item.version) continue
          try {
            await this.#copy(clientId, root, temporary, kept, group, item)
          } catch (error) {
            const failure = folderError(error)
            if (failure.problem !== "busy" && failure.problem !== "linked") throw error
            skipped ??= failure
          }
        }
      }
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
    if (skipped !== undefined) throw skipped
  }

  async #prepare(clientId: string, folder: string, kept: Kept): Promise<string> {
    if (kept.create === folder) await mkdir(folder, { recursive: true })
    const root = await openRoot(folder, this.#options.dir)
    if (kept.folder === folder) return root
    for (const name of SUBFOLDERS) await subfolder(root, name)
    for (const [key, { path }] of Object.entries(kept.files)) {
      if ((await findInside(root, path)) === undefined) delete kept.files[key]
    }
    for (const [key, path] of Object.entries(kept.homes)) {
      if ((await findInside(root, path)) === undefined) delete kept.homes[key]
    }
    kept.folder = folder
    delete kept.create
    this.#save(clientId, kept)
    return root
  }

  async #copy(
    clientId: string,
    root: string,
    temporary: string,
    kept: Kept,
    group: FolderGroup,
    item: FolderItem,
  ): Promise<void> {
    const { dir } = this.#options
    const { signal } = this.#closing
    const { key, version, source, suffix, extension } = item
    const content = "text" in source ? source : await findMedia(dir, source.media)
    if (content === undefined) return
    const hash = await writeTemporary(temporary, content, signal)
    const known = kept.files[key]
    if (
      known?.path.endsWith(`.${extension}`) &&
      (await isUntouched(root, known.path, known.hash, signal))
    ) {
      await replaceFile(root, known.path, temporary)
      kept.files[key] = { path: known.path, version, hash }
      this.#save(clientId, kept)
      return
    }
    let parent = group.hasHome ? kept.homes[group.id] : group.parent
    if (parent === undefined) {
      parent = await newSubfolder(root, group.parent, await groupName(dir, group))
      kept.homes[group.id] = parent
      this.#save(clientId, kept)
    }
    const name = group.hasHome ? basename(parent) : await groupName(dir, group)
    const path = await placeFile(root, parent, `${name}${suffix}`, extension, temporary)
    kept.files[key] = { path, version, hash }
    this.#save(clientId, kept)
  }

  #read(clientId: string): Kept | undefined {
    const key = recordOf(clientId)
    const stored = readRecord(this.#options.dir, key)
    if (stored === undefined) return undefined
    const { version, folder, create, homes, files } = stored
    if (version === 1 && isRecord(homes) && isRecord(files)) {
      return {
        ...(typeof folder === "string" ? { folder } : {}),
        ...(typeof create === "string" ? { create } : {}),
        homes: homes as Kept["homes"],
        files: files as unknown as Kept["files"],
      }
    }
    setRecordAside(this.#options.dir, key, "not a valid client folder")
    return undefined
  }

  #write(clientId: string, kept: Kept): boolean {
    return writeRecord(
      this.#options.dir,
      recordOf(clientId),
      JSON.stringify({ version: 1, ...kept }),
    )
  }

  #save(clientId: string, kept: Kept): void {
    if (!this.#write(clientId, kept)) throw new FolderError("failed")
  }
}

function recordOf(clientId: string): string {
  return `client-folder/${clientId}.json`
}
