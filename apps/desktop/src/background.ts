import { readFileSync, renameSync, writeFileSync } from "node:fs"
import type { BackgroundSettings, BackgroundState } from "@aivora/contracts"
import type { BrowserWindow, PowerSaveBlocker } from "electron"

export interface BackgroundOptions {
  readonly filePath: string
  readonly createTray: (() => { destroy(): void }) | undefined
  readonly staysInDock?: boolean
  readonly sleepBlocker: Pick<PowerSaveBlocker, "start" | "stop">
  readonly onLog: (line: string) => void
}

export interface Background {
  state(): BackgroundState
  change(change: unknown): BackgroundState
  attach(
    window: Pick<BrowserWindow, "on" | "once" | "hide" | "isFullScreen" | "setFullScreen">,
  ): void
  leave(): void
}

function settingsFrom(value: unknown, base: BackgroundSettings): BackgroundSettings {
  if (typeof value !== "object" || value === null) return base
  const { keepInTray, preventSleep } = value as Record<string, unknown>
  return {
    keepInTray: typeof keepInTray === "boolean" ? keepInTray : base.keepInTray,
    preventSleep: typeof preventSleep === "boolean" ? preventSleep : base.preventSleep,
  }
}

function readSettings(filePath: string): BackgroundSettings {
  const off = { keepInTray: false, preventSleep: false }
  try {
    return settingsFrom(JSON.parse(readFileSync(filePath, "utf8")), off)
  } catch {
    return off
  }
}

export function createBackground(options: BackgroundOptions): Background {
  const { filePath, createTray, staysInDock = false, sleepBlocker, onLog } = options
  let settings = readSettings(filePath)
  let tray: { destroy(): void } | undefined
  let blocker: number | undefined
  let leaving = false

  function apply(): void {
    if (!settings.keepInTray) {
      tray?.destroy()
      tray = undefined
    } else if (tray === undefined) {
      try {
        tray = createTray?.()
      } catch (error) {
        onLog(`the tray icon could not be created: ${String(error)}`)
      }
    }

    if (settings.preventSleep) {
      blocker ??= sleepBlocker.start("prevent-app-suspension")
    } else if (blocker !== undefined) {
      sleepBlocker.stop(blocker)
      blocker = undefined
    }
  }

  const state = (): BackgroundState => ({ ...settings, trayAvailable: createTray !== undefined })

  apply()

  return {
    state,
    change(change) {
      const next = settingsFrom(change, settings)
      writeFileSync(`${filePath}.tmp`, `${JSON.stringify(next)}\n`)
      renameSync(`${filePath}.tmp`, filePath)
      settings = next
      apply()
      return state()
    },
    attach(window) {
      window.on("session-end", () => {
        leaving = true
      })
      window.on("close", (event) => {
        if (leaving || (tray === undefined && !staysInDock)) return
        event.preventDefault()
        if (staysInDock && window.isFullScreen()) {
          window.once("leave-full-screen", () => window.hide())
          window.setFullScreen(false)
          return
        }
        window.hide()
      })
    },
    leave() {
      leaving = true
    },
  }
}
