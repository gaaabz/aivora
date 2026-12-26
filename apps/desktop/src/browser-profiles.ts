import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import {
  type BrowserProfileCommand,
  type BrowserProfileOutcome,
  isClientId,
  META_ORIGINS,
  META_START_URL,
  parseBrowserProfileCommand,
  TIKTOK_ORIGINS,
  TIKTOK_START_URL,
} from "@aivora/contracts"
import type { Session } from "electron"
import { clientPartitionName, clientStorageName } from "./browser-policy.ts"

export type ProfileSession = Pick<Session, "clearAuthCache" | "clearData" | "clearStorageData">

export interface BrowserProfilesOptions {
  readonly filePath: string
  readonly partitionsDir: string
  readonly sessionOf: (partition: string) => ProfileSession
  readonly closeView: (clientId: string) => Promise<void>
  readonly forgetAccesses: (clientId: string) => Promise<void>
  readonly onLog?: (line: string) => void
}

export interface BrowserProfiles {
  allowedOrigins(clientId: string): readonly string[]
  partition(clientId: string): string
  startUrl(clientId: string): string
  refusal(clientId: string): string | undefined
  finishDeletions(): Promise<void>
  run(command: unknown): Promise<BrowserProfileOutcome>
}

interface ProfilesState {
  readonly meta: readonly string[]
  readonly tiktok: readonly string[]
  readonly deleting: readonly string[]
}

const RESTART_MESSAGE =
  "El perfil de navegador de este cliente se está borrando. Reinicia Aivora para volver a usarlo."
const OFF_MESSAGE =
  "Este cliente no tiene activado Meta ni TikTok. Activa el que uses en Ajustes › Clientes para abrir el navegador."

function idsOf(value: unknown): readonly string[] {
  if (!Array.isArray(value) || !value.every(isClientId)) throw new Error("not a list of client ids")
  return value
}

function without(ids: readonly string[], id: string): readonly string[] {
  return ids.filter((candidate) => candidate !== id)
}

export function createBrowserProfiles(options: BrowserProfilesOptions): BrowserProfiles {
  const { filePath, partitionsDir } = options
  const log = options.onLog ?? (() => {})
  const opened = new Set<string>()
  let state = load()

  function load(): ProfilesState {
    try {
      const stored = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>
      return {
        meta: idsOf(stored.meta),
        tiktok: idsOf(stored.tiktok ?? []),
        deleting: idsOf(stored.deleting),
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        log("the browser profiles could not be read: no client has Meta or TikTok enabled")
      }
      return { meta: [], tiktok: [], deleting: [] }
    }
  }

  function save(next: ProfilesState): void {
    const temporary = `${filePath}.tmp`
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(temporary, JSON.stringify({ version: 1, ...next }))
    renameSync(temporary, filePath)
    state = next
  }

  function partition(clientId: string): string {
    if (state.deleting.includes(clientId)) throw new Error("the browser profile is being deleted")
    const name = clientPartitionName(clientId)
    opened.add(clientId)
    return name
  }

  async function clear(clientId: string): Promise<void> {
    const session = options.sessionOf(clientPartitionName(clientId))
    await session.clearStorageData()
    await session.clearData()
    await session.clearAuthCache()
  }

  async function removeFolder(clientId: string): Promise<void> {
    await rm(join(partitionsDir, clientStorageName(clientId)), {
      recursive: true,
      force: true,
      maxRetries: 3,
    })
    save({ ...state, deleting: without(state.deleting, clientId) })
  }

  async function apply({ operation, clientId }: BrowserProfileCommand): Promise<void> {
    if (operation === "status") return
    if (state.deleting.includes(clientId)) throw new Error(RESTART_MESSAGE)
    const meta = without(state.meta, clientId)
    const tiktok = without(state.tiktok, clientId)
    if (operation === "enable_meta") {
      save({ ...state, meta: [...meta, clientId] })
      return
    }
    if (operation === "enable_tiktok") {
      save({ ...state, tiktok: [...tiktok, clientId] })
      return
    }
    if (operation === "disable_meta" || operation === "disable_tiktok") {
      save({ ...state, ...(operation === "disable_meta" ? { meta } : { tiktok }) })
      await options.closeView(clientId)
      return
    }
    if (operation === "close_session") {
      await options.closeView(clientId)
      partition(clientId)
      await clear(clientId)
      return
    }
    save({ meta, tiktok, deleting: [...state.deleting, clientId] })
    await options.closeView(clientId)
    await options.forgetAccesses(clientId)
    if (opened.has(clientId)) await clear(clientId)
    else await removeFolder(clientId)
  }

  return {
    allowedOrigins: (clientId) =>
      state.deleting.includes(clientId)
        ? []
        : [
            ...(state.meta.includes(clientId) ? META_ORIGINS : []),
            ...(state.tiktok.includes(clientId) ? TIKTOK_ORIGINS : []),
          ],
    partition,
    startUrl: (clientId) => (state.meta.includes(clientId) ? META_START_URL : TIKTOK_START_URL),
    refusal(clientId) {
      if (state.deleting.includes(clientId)) return RESTART_MESSAGE
      return state.meta.includes(clientId) || state.tiktok.includes(clientId)
        ? undefined
        : OFF_MESSAGE
    },
    async finishDeletions() {
      for (const clientId of state.deleting) {
        try {
          await options.forgetAccesses(clientId)
          await removeFolder(clientId)
        } catch {
          log("a deleted browser profile is still on disk: it will be removed on the next start")
        }
      }
    },
    async run(input) {
      const command = parseBrowserProfileCommand(input)
      if (command === undefined) return { ok: false, message: "La petición no es válida." }
      try {
        await apply(command)
      } catch (error) {
        const message = error instanceof Error ? error.message : ""
        if (message === RESTART_MESSAGE) return { ok: false, message }
        log(`browser profile ${command.operation} failed`)
        return {
          ok: false,
          message: state.deleting.includes(command.clientId)
            ? "No se pudo borrar todo todavía. Reinicia Aivora para terminar de borrarlo."
            : "No se pudo completar el cambio. Inténtalo de nuevo.",
        }
      }
      return {
        ok: true,
        profile: {
          metaEnabled: state.meta.includes(command.clientId),
          tiktokEnabled: state.tiktok.includes(command.clientId),
          restartNeeded: state.deleting.includes(command.clientId),
        },
      }
    },
  }
}
