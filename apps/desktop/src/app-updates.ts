import { existsSync } from "node:fs"
import {
  type AppUpdateAction,
  type AppUpdateState,
  isAppUpdateAction,
  RELEASES_URL,
} from "@aivora/contracts"
import type { AppUpdater, NsisUpdater, UpdateCheckResult } from "electron-updater"
import { releaseNotes } from "./release-notes.ts"

export const FIRST_CHECK_MS = 15_000
export const CHECK_INTERVAL_MS = 60 * 60_000
export const CHECK_TIMEOUT_MS = 90_000
export const STALL_TIMEOUT_MS = 60_000

const FILES_NOT_READY = "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND"
const NO_NOTES = { items: [], totalItems: 0 }

export type Updater = Pick<AppUpdater, "checkForUpdates" | "downloadUpdate" | "on" | "once"> &
  Partial<Pick<NsisUpdater, "install">>

export interface AppUpdatesOptions {
  readonly currentVersion: string
  readonly updater: Updater | undefined
  readonly onState: (state: AppUpdateState) => void
  readonly quit: () => void
  readonly relaunch: () => void
  readonly openPage?: (url: string) => void
  readonly onLog?: (line: string) => void
}

export interface AppUpdates {
  run(action?: unknown): Promise<AppUpdateState>
  installOnQuit(): void
}

function reasonOf(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error)
  if (/checksum mismatch/.test(detail)) {
    return "El archivo descargado no coincide con el publicado y se descartó."
  }
  if (/ERR_CONTENT_LENGTH_MISMATCH|ERR_CONNECTION_(RESET|CLOSED|ABORTED)|aborted/.test(detail)) {
    return "La conexión se cortó."
  }
  if (/net::ERR_/.test(detail)) return "No hay conexión con el servidor de actualizaciones."
  if (detail === "cancelled" || detail === "timeout") return "El servidor dejó de responder."
  return `La actualización no se pudo completar: ${(detail.split("\n")[0] ?? "").slice(0, 200)}`
}

function nothingPublished(error: unknown): boolean {
  return (
    (error as { readonly code?: unknown }).code === FILES_NOT_READY ||
    String(error).includes("No published versions on GitHub")
  )
}

function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

export function createAppUpdates(options: AppUpdatesOptions): AppUpdates {
  const log = options.onLog ?? (() => {})
  let state: AppUpdateState = {
    status: "idle",
    currentVersion: options.currentVersion,
    version: null,
    releasedAt: null,
    notes: NO_NOTES,
    downloadPercent: null,
    message: null,
    opensDownloadPage: options.openPage !== undefined,
  }
  if (options.updater === undefined) {
    state = {
      ...state,
      status: "disabled",
      message: "Las actualizaciones automáticas solo funcionan en la aplicación instalada.",
    }
    return { run: async () => state, installOnQuit() {} }
  }

  const updater: Updater = options.updater
  let offer: UpdateCheckResult | undefined
  let installer: string | undefined
  let installing = false
  let running: { readonly action: AppUpdateAction; readonly done: Promise<void> } | undefined
  let stall: ReturnType<typeof setTimeout> | undefined

  function set(change: Partial<AppUpdateState>): void {
    state = { ...state, ...change }
    options.onState(state)
  }

  function watchForStall(): void {
    clearTimeout(stall)
    stall = setTimeout(() => offer?.cancellationToken?.cancel(), STALL_TIMEOUT_MS)
  }

  async function ask(): Promise<void> {
    const found = await within(CHECK_TIMEOUT_MS, updater.checkForUpdates())
    if (found?.isUpdateAvailable !== true) {
      if (state.status !== "downloaded") {
        set({ status: "up-to-date", version: null, notes: NO_NOTES, message: null })
      }
      return
    }
    offer = found
    const { version, releaseDate, releaseNotes: notes } = found.updateInfo
    if (state.status === "downloaded" && state.version === version) return
    set({
      status: "available",
      version,
      releasedAt: releaseDate ?? null,
      notes: releaseNotes(notes),
      downloadPercent: null,
      message: null,
    })
  }

  async function check(): Promise<void> {
    const offered = state.status === "available" || state.status === "downloaded"
    if (!offered) set({ status: "checking", message: null })
    try {
      await ask()
    } catch (error) {
      log(`update check failed: ${String(error)}`)
      if (offered) return
      set(
        nothingPublished(error)
          ? { status: "up-to-date" }
          : { status: "error", message: reasonOf(error) },
      )
    }
  }

  async function download(): Promise<void> {
    if (state.status !== "available") return
    if (options.openPage !== undefined) {
      options.openPage(`${RELEASES_URL}/tag/v${encodeURIComponent(state.version ?? "")}`)
      return
    }
    await ask().catch((error: unknown) => log(`update check failed: ${String(error)}`))
    if (state.status !== "available") return
    set({ status: "downloading", downloadPercent: 0, message: null })
    watchForStall()
    try {
      installer = (await updater.downloadUpdate(offer?.cancellationToken))[0]
      set({ status: "downloaded", downloadPercent: 100 })
    } catch (error) {
      log(`update download failed: ${String(error)}`)
      set({ status: "available", downloadPercent: null, message: reasonOf(error) })
    } finally {
      clearTimeout(stall)
    }
  }

  async function install(): Promise<void> {
    if (state.status !== "downloaded") return
    if (installer === undefined || !existsSync(installer)) {
      set({
        status: "available",
        downloadPercent: null,
        message: "El instalador descargado ya no está en este equipo.",
      })
      return
    }
    installing = true
    log("closing to install the update")
    options.quit()
  }

  const steps = { check, download, install }

  async function run(action: AppUpdateAction): Promise<void> {
    if (running?.action === "check") {
      await running.done
      if (action === "check") return
    }
    if (running !== undefined || installing) return
    const done = steps[action]()
    running = { action, done }
    await done.finally(() => {
      running = undefined
    })
  }

  updater.on("download-progress", ({ percent }) => {
    if (state.status !== "downloading") return
    watchForStall()
    set({ downloadPercent: percent })
  })
  setTimeout(() => void run("check"), FIRST_CHECK_MS)
  setInterval(() => void run("check"), CHECK_INTERVAL_MS)

  return {
    async run(action) {
      if (isAppUpdateAction(action)) await run(action)
      return state
    },
    installOnQuit() {
      if (!installing) return
      updater.once("error", () => options.relaunch())
      log("starting the installer")
      updater.install?.(true, true)
    },
  }
}
