import { randomUUID } from "node:crypto"
import { createWriteStream } from "node:fs"
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import type { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import {
  type AudioFormat,
  audioFormat,
  type ConversionProgress,
  FILE_HEAD_BYTES,
  type FileSource,
  type ImportedFile,
  isClientId,
  isHeic,
  isMov,
  LIBRARY_LIMITS,
  type LibraryFile,
  type LibraryRefusalCode,
  type LibraryRemoval,
  mediaName,
  mediaPath,
  type PieceMediaFile,
  parseImportedFiles,
  parsePieceMedia,
  type WebOrigin,
} from "@aivora/contracts"
import type { ClientsStore } from "../clients/clients-store.ts"
import { readRecord, removeRecord, setRecordAside, writeRecord } from "../database.ts"
import { readDesignSource } from "../designs/design-source.ts"
import type { FitImage } from "../images/image-fitter.ts"
import { cleanPng, isPng, type PixelSize, pngSize } from "../images/png.ts"
import type { LotesStore } from "../lotes/lotes-store.ts"
import { REMOVE } from "../managed-install.ts"
import { cleanMp4File, isHevcFile } from "../videos/mp4.ts"
import { transcriptKey } from "../videos/speech.ts"
import { jpegSize } from "./jpeg.ts"
import type { MediaConverter } from "./media-converter.ts"
import { createDownload, type Download } from "./web-download.ts"
import { type PageImage, pageImages } from "./web-page.ts"

const LIBRARY_FILE = "library.json"
const IMPORTS_DIR = "library-imports"
const MAX_ATTACHED = 80
const MAX_PAGE_BYTES = 5 * 1024 * 1024
const WEB_IMAGES = "image/png, image/jpeg, image/webp;q=0.8"

export class LibraryError extends Error {
  readonly code: LibraryRefusalCode

  constructor(code: LibraryRefusalCode, message: string) {
    super(message)
    this.code = code
  }
}

export interface AttachedFile {
  readonly name: string
  readonly file: LibraryFile
}

export interface LibraryStoreOptions {
  readonly dir?: string
  readonly clients: Pick<ClientsStore, "list">
  readonly lotes: Pick<LotesStore, "list">
  readonly converter: MediaConverter
  readonly inBrand?: (clientId: string, id: string) => boolean
  readonly fit?: FitImage
  readonly download?: Download
  readonly onChange?: (clientId: string) => void
}

export interface ImportWork {
  readonly signal: AbortSignal
  readonly onProgress: (progress: ConversionProgress) => void
}

const IDLE_WORK: ImportWork = {
  signal: new AbortController().signal,
  onProgress: () => undefined,
}

export function tooLarge(most: number = LIBRARY_LIMITS.videoBytes): LibraryError {
  return new LibraryError("too_large", `El archivo supera el máximo de ${most / 1024 / 1024} MB.`)
}

export function cancelled(): LibraryError {
  return new LibraryError("cancelled", "Se canceló la conversión.")
}

async function discard(...paths: readonly string[]): Promise<void> {
  for (const path of paths) await rm(path, REMOVE).catch(() => undefined)
}

function notSaved(): LibraryError {
  return new LibraryError("library_failed", "El archivo no se pudo guardar en el disco.")
}

function limited(most: number) {
  return async function* (source: AsyncIterable<Buffer>) {
    let size = 0
    for await (const chunk of source) {
      size += chunk.length
      if (size > most) throw tooLarge(most)
      yield chunk
    }
  }
}

async function headOf(path: string): Promise<Buffer> {
  const file = await open(path, "r")
  try {
    const { buffer, bytesRead } = await file.read(
      Buffer.alloc(FILE_HEAD_BYTES),
      0,
      FILE_HEAD_BYTES,
      0,
    )
    return buffer.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}

async function needsConversion(path: string): Promise<boolean> {
  const head = await headOf(path)
  return isMov(head) || (head.toString("latin1", 4, 8) === "ftyp" && isHevcFile(path))
}

async function cleanImage(path: string, id: string): Promise<PieceMediaFile> {
  if ((await stat(path)).size > LIBRARY_LIMITS.storedImageBytes) {
    throw new LibraryError("too_large", "La imagen pesa demasiado.")
  }
  const image = cleanPng(await readFile(path))
  const size = image === undefined ? undefined : pngSize(image)
  if (image === undefined || size === undefined) {
    throw new LibraryError("invalid_file", "La imagen está dañada.")
  }
  if (Math.max(size.width, size.height) > LIBRARY_LIMITS.storedSide) {
    throw new LibraryError("too_large", "La imagen tiene demasiados píxeles.")
  }
  await writeFile(path, image)
  return { id, type: "image", mime: "image/png", ...size }
}

function fittedSize({ width, height }: PixelSize): PixelSize {
  const { imagePixels, imageSide, storedSide } = LIBRARY_LIMITS
  if (width * height > imagePixels || Math.max(width, height) > imageSide) {
    throw new LibraryError("too_large", "La imagen tiene demasiados píxeles.")
  }
  const scale = Math.min(1, storedSide / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

async function cleanFile(path: string, id: string): Promise<PieceMediaFile> {
  const head = await headOf(path)
  if (isPng(head)) return cleanImage(path, id)
  if (head.toString("latin1", 4, 8) !== "ftyp" || isHeic(head)) {
    throw new LibraryError(
      "unsupported_type",
      "Solo se admiten PNG, JPEG, WebP, HEIC, MP4, MOV, MP3, M4A y WAV.",
    )
  }
  const info = cleanMp4File(path)
  if (info === undefined) {
    throw new LibraryError("invalid_file", "El vídeo está incompleto o no es un MP4 válido.")
  }
  const parsed = parsePieceMedia({ id, type: "video", mime: "video/mp4", ...info })
  if (!parsed.ok) throw new LibraryError("invalid_file", parsed.error)
  return parsed.value
}

export class LibraryStore {
  readonly #dir: string | undefined
  readonly #clients: Pick<ClientsStore, "list">
  readonly #lotes: Pick<LotesStore, "list">
  readonly #converter: MediaConverter
  readonly #inBrand: (clientId: string, id: string) => boolean
  readonly #fit: FitImage
  readonly #download: Download
  readonly #onChange: (clientId: string) => void
  readonly #ready: Promise<unknown>
  readonly #attached = new Map<string, AttachedFile & { readonly threadId: string }>()

  constructor({
    dir,
    clients,
    lotes,
    converter,
    inBrand = () => false,
    fit = async () => undefined,
    download = createDownload(),
    onChange = () => undefined,
  }: LibraryStoreOptions) {
    this.#dir = dir
    this.#clients = clients
    this.#lotes = lotes
    this.#converter = converter
    this.#inBrand = inBrand
    this.#fit = fit
    this.#download = download
    this.#onChange = onChange
    this.#ready =
      dir === undefined
        ? Promise.resolve()
        : rm(join(dir, IMPORTS_DIR), REMOVE).catch(() => undefined)
  }

  all(): readonly ImportedFile[] {
    return this.#clients.list().flatMap(({ id }) => this.#files(id))
  }

  list(clientId: string): readonly ImportedFile[] {
    return this.#files(clientId).filter(({ recreates }) => recreates === undefined)
  }

  recreations(clientId: string): readonly ImportedFile[] {
    return this.#files(clientId).filter(({ recreates }) => recreates !== undefined)
  }

  isRecreation(clientId: string, id: unknown): boolean {
    return this.recreations(clientId).some(({ file }) => file.id === id)
  }

  keepRecreation(entry: ImportedFile & { readonly recreates: string }): void {
    const root = this.#clientRoot(entry.clientId)
    this.#save(root, entry.clientId, [...this.#files(entry.clientId), entry])
  }

  #files(clientId: string): readonly ImportedFile[] {
    if (this.#dir === undefined || !isClientId(clientId)) return []
    const key = this.#key(clientId)
    const stored = readRecord(this.#dir, key)
    if (stored === undefined) return []
    const parsed = parseImportedFiles(stored.version === 1 ? stored.files : undefined)
    if (parsed.ok) return parsed.value.filter((entry) => entry.clientId === clientId)
    setRecordAside(this.#dir, key, "not a valid list of imported files")
    return []
  }

  async add(
    clientId: string,
    name: string,
    source: Readable,
    work: ImportWork = IDLE_WORK,
  ): Promise<ImportedFile> {
    const root = this.#clientRoot(clientId)
    return this.#keep(root, clientId, await this.#receive(root, name, source, work))
  }

  async photo(source: Readable, signal: AbortSignal): Promise<Buffer> {
    const received = await this.#temporary(this.#root())
    const converted = `${received}.png`
    try {
      await pipeline(source, limited(LIBRARY_LIMITS.imageBytes), createWriteStream(received))
      if (!isHeic(await headOf(received))) {
        throw new LibraryError("unsupported_type", "La foto no es un HEIC.")
      }
      await this.#converter.photo(received, converted, signal)
      const image = cleanPng(await readFile(converted))
      if (image === undefined) throw new LibraryError("invalid_file", "La imagen está dañada.")
      return image
    } catch (error) {
      throw error instanceof LibraryError ? error : notSaved()
    } finally {
      await discard(received, converted)
    }
  }

  async close(): Promise<void> {
    await this.#converter.close()
  }

  async attach(threadId: string, name: string, source: Readable): Promise<void> {
    const root = this.#root()
    const received = await this.#receive(root, name, source, IDLE_WORK)
    this.#attached.set(received.file.id, { ...received, threadId })
    const [oldest] = this.#attached.keys()
    if (this.#attached.size <= MAX_ATTACHED || oldest === undefined) return
    this.#attached.delete(oldest)
    await rm(join(root, IMPORTS_DIR, oldest), REMOVE).catch(() => undefined)
  }

  attached(threadId: string): readonly AttachedFile[] {
    return [...this.#attached.values()].filter((entry) => entry.threadId === threadId)
  }

  async saveAttached(threadId: string, clientId: string, id: unknown): Promise<ImportedFile> {
    const root = this.#clientRoot(clientId)
    const entry = this.attached(threadId).find(({ file }) => file.id === id)
    if (entry === undefined) {
      throw new LibraryError(
        "unknown_media",
        "Esta foto no está entre las adjuntas de esta conversación. Si Aivora se reinició, pide a la persona que la adjunte otra vez.",
      )
    }
    this.#attached.delete(entry.file.id)
    return this.#keep(root, clientId, entry)
  }

  async #temporary(root: string): Promise<string> {
    await this.#ready
    await mkdir(join(root, IMPORTS_DIR), { recursive: true })
    return join(root, IMPORTS_DIR, randomUUID())
  }

  async #receive(
    root: string,
    name: string,
    source: Readable,
    { signal, onProgress }: ImportWork,
  ): Promise<AttachedFile> {
    const received = await this.#temporary(root)
    const converted = `${received}.mp4`
    try {
      await pipeline(
        source,
        limited(LIBRARY_LIMITS.videoBytes),
        createWriteStream(received, { flags: "wx" }),
      )
      const format = audioFormat(await headOf(received), name)
      if (format !== undefined) {
        return await this.#receiveAudio(name, received, converted, format, { signal, onProgress })
      }
      if (await needsConversion(received)) {
        await this.#converter.video(received, converted, signal, onProgress)
        await rename(converted, received)
      }
      const file = await cleanFile(received, basename(received))
      if (signal.aborted) throw cancelled()
      return { name: mediaName(name), file }
    } catch (error) {
      await discard(received, converted)
      throw error instanceof LibraryError ? error : notSaved()
    }
  }

  async #receiveAudio(
    name: string,
    received: string,
    converted: string,
    format: AudioFormat,
    { signal, onProgress }: ImportWork,
  ): Promise<AttachedFile> {
    if ((await stat(received)).size > LIBRARY_LIMITS.audioBytes) {
      throw tooLarge(LIBRARY_LIMITS.audioBytes)
    }
    const durationMs = await this.#converter.audio(received, converted, format, signal, onProgress)
    if (signal.aborted) throw cancelled()
    await rename(converted, received)
    const file = { id: basename(received), type: "audio", mime: "audio/mp4", durationMs } as const
    return { name: mediaName(name), file }
  }

  async webImages(
    url: string,
    signal: AbortSignal,
  ): Promise<{ readonly page: string; readonly images: readonly PageImage[] }> {
    const page = await this.#download(
      { url, accept: "text/html", maxBytes: MAX_PAGE_BYTES },
      signal,
    )
    return { page: page.url, images: pageImages(page) }
  }

  async saveFromWeb(
    clientId: string,
    name: string,
    web: WebOrigin,
    signal: AbortSignal,
  ): Promise<ImportedFile> {
    this.#clientRoot(clientId)
    const { body } = await this.#download(
      { url: web.image, accept: WEB_IMAGES, maxBytes: LIBRARY_LIMITS.imageBytes },
      signal,
    )
    return this.made(
      clientId,
      name,
      undefined,
      async (output) => {
        await this.#writeWebImage(body, output, signal)
        signal.throwIfAborted()
      },
      { web },
    )
  }

  async #writeWebImage(data: Buffer, output: string, signal: AbortSignal): Promise<void> {
    if (data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP") {
      const received = `${output}.webp`
      try {
        await writeFile(received, data)
        return await this.#converter.photo(received, output, signal, "webp_pipe")
      } finally {
        await discard(received)
      }
    }
    const png = isPng(data)
    if (!png && data.toString("latin1", 0, 3) !== "\xff\xd8\xff") {
      throw new LibraryError(
        "unsupported_type",
        "Esa dirección no contiene una foto PNG, JPEG o WebP. AVIF, GIF, SVG y otros formatos no se admiten.",
      )
    }
    const image = png ? cleanPng(data) : data
    const size = image === undefined ? undefined : png ? pngSize(image) : jpegSize(image)
    if (image === undefined || size === undefined) {
      throw new LibraryError("invalid_file", "La imagen está dañada.")
    }
    const target = fittedSize(size)
    const ready = png && target.width === size.width && target.height === size.height
    const fitted = ready ? image : await this.#fit(image, target)
    if (fitted === undefined) throw new LibraryError("invalid_file", "La imagen está dañada.")
    await writeFile(output, fitted)
  }

  async made(
    clientId: string,
    name: string,
    from: readonly FileSource[] | undefined,
    write: (output: string) => Promise<void>,
    made: Pick<ImportedFile, "madeWithAi" | "web"> = {},
  ): Promise<ImportedFile> {
    const root = this.#clientRoot(clientId)
    const output = await this.#temporary(root)
    try {
      await write(output)
      const file = await cleanFile(output, basename(output))
      return await this.#keep(root, clientId, {
        name: mediaName(name),
        file,
        ...(from === undefined ? {} : { from }),
        ...made,
      })
    } catch (error) {
      await discard(output)
      throw error
    }
  }

  async #keep(
    root: string,
    clientId: string,
    {
      name,
      file,
      from,
      madeWithAi,
      web,
    }: AttachedFile & Pick<ImportedFile, "from" | "madeWithAi" | "web">,
  ): Promise<ImportedFile> {
    const received = join(root, IMPORTS_DIR, file.id)
    const target = join(root, mediaPath({ clientId, id: file.id, mime: file.mime }))
    const entry = {
      clientId,
      name,
      file,
      ...(from === undefined ? {} : { from }),
      ...(madeWithAi === undefined ? {} : { madeWithAi }),
      ...(web === undefined ? {} : { web }),
    }
    try {
      await mkdir(dirname(target), { recursive: true })
      await rename(received, target)
      this.#save(root, clientId, [...this.#files(clientId), entry])
      return entry
    } catch {
      await discard(received, target)
      throw notSaved()
    }
  }

  async remove({ clientId, id, confirmed }: LibraryRemoval): Promise<void> {
    const root = this.#clientRoot(clientId)
    const files = this.#files(clientId)
    const entry = files.find(({ file }) => file.id === id)
    if (entry === undefined) {
      throw new LibraryError("unknown_media", "Este archivo ya no está en la biblioteca.")
    }
    const uses = this.#uses(root, clientId, id)
    const inBrand = this.#inBrand(clientId, id)
    if (inBrand && uses === 0 && !confirmed) {
      throw new LibraryError(
        "in_use",
        "La marca de este cliente usa este archivo. Si lo borras, deja de estar entre los importados, pero Aivora guarda la copia que necesita la marca.",
      )
    }
    if (uses > 0 && !confirmed) {
      throw new LibraryError(
        "in_use",
        `${uses === 1 ? "Una pieza usa" : `${uses} piezas usan`} este archivo. Si lo borras, deja de estar entre los importados, pero Aivora guarda la copia que necesitan las piezas para que no se rompan.`,
      )
    }
    this.#save(
      root,
      clientId,
      files.filter((candidate) => candidate !== entry),
    )
    if (uses > 0 || inBrand) return
    await rm(join(root, transcriptKey(clientId, id)), REMOVE).catch(() => undefined)
    removeRecord(root, transcriptKey(clientId, id))
    const path = join(root, mediaPath({ clientId, id, mime: entry.file.mime }))
    if (entry.recreates !== undefined) {
      await rm(path.replace(/\.png$/, ".source.json"), REMOVE).catch(() => undefined)
    }
    await rm(path, REMOVE).catch(() => {
      process.stderr.write(`aivora-backend: the imported file ${id} could not be removed\n`)
    })
  }

  #uses(root: string, clientId: string, id: string): number {
    return this.#lotes
      .list()
      .pieces.filter(
        (piece) =>
          piece.clientId === clientId &&
          piece.media
            .flatMap(({ versions = [], ...shown }) => [shown, ...versions])
            .some(
              (file) =>
                file.id === id ||
                readDesignSource(root, clientId, file.id)?.html.includes(`"${id}"`) === true,
            ),
      ).length
  }

  #clientRoot(clientId: string): string {
    if (!this.#clients.list().some((client) => client.id === clientId)) {
      throw new LibraryError("unknown_client", "Este cliente no existe.")
    }
    return this.#root()
  }

  #root(): string {
    if (this.#dir === undefined) {
      throw new LibraryError(
        "library_failed",
        "Aivora no tiene una carpeta donde guardar archivos.",
      )
    }
    return this.#dir
  }

  #key(clientId: string): string {
    return `media/${clientId}/${LIBRARY_FILE}`
  }

  #save(root: string, clientId: string, files: readonly ImportedFile[]): void {
    if (!writeRecord(root, this.#key(clientId), JSON.stringify({ version: 1, files }))) {
      throw new LibraryError("library_failed", "La biblioteca no se pudo guardar en el disco.")
    }
    this.#onChange(clientId)
  }
}
