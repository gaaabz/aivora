import { EventEmitter } from "node:events"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BrowserWindow } from "electron"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { type BackgroundOptions, createBackground } from "../src/background.ts"

let folder = ""
let filePath = ""

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "aivora-background-"))
  filePath = join(folder, "background-settings.json")
})

afterEach(() => rmSync(folder, { recursive: true, force: true }))

function open(change: Partial<BackgroundOptions> = {}) {
  const trays = { created: 0, destroyed: 0 }
  const blockers: string[] = []
  const background = createBackground({
    filePath,
    createTray: () => {
      trays.created += 1
      return {
        destroy: () => {
          trays.destroyed += 1
        },
      }
    },
    sleepBlocker: {
      start: (type) => blockers.push(`start ${type}`),
      stop: (id) => {
        blockers.push(`stop ${id}`)
        return true
      },
    },
    onLog: () => undefined,
    ...change,
  })
  const window = Object.assign(new EventEmitter(), {
    hidden: false,
    fullScreen: false,
    isFullScreen() {
      return this.fullScreen
    },
    setFullScreen(on: boolean) {
      this.fullScreen = on
    },
    hide() {
      this.hidden = true
    },
  })
  background.attach(window as unknown as BrowserWindow)
  const close = (): "hidden" | "closed" => {
    window.hidden = false
    let prevented = false
    window.emit("close", {
      preventDefault: () => {
        prevented = true
      },
    })
    expect(window.hidden).toBe(prevented)
    return prevented ? "hidden" : "closed"
  }
  return { background, trays, blockers, window, close }
}

describe("background", () => {
  it("is off by default and closes as always", () => {
    const { background, trays, blockers, close } = open()
    expect(background.state()).toEqual({
      keepInTray: false,
      preventSleep: false,
      trayAvailable: true,
    })
    expect(close()).toBe("closed")
    expect(trays.created).toBe(0)
    expect(blockers).toEqual([])
  })

  it("hides the window while the tray setting is on and closes again once it is off", () => {
    const { background, trays, close } = open()
    background.change({ keepInTray: true })
    background.change({ keepInTray: true })
    expect(trays).toEqual({ created: 1, destroyed: 0 })
    expect(close()).toBe("hidden")
    background.change({ keepInTray: false })
    expect(trays).toEqual({ created: 1, destroyed: 1 })
    expect(close()).toBe("closed")
  })

  it("lets the window close when the app is quitting or the system session ends", () => {
    const quitting = open()
    quitting.background.change({ keepInTray: true })
    quitting.background.leave()
    expect(quitting.close()).toBe("closed")

    const ending = open()
    expect(ending.close()).toBe("hidden")
    ending.window.emit("session-end")
    expect(ending.close()).toBe("closed")
  })

  it("never hides the window without an icon to bring it back", () => {
    const missing = open({ createTray: undefined })
    expect(missing.background.change({ keepInTray: true }).trayAvailable).toBe(false)
    expect(missing.close()).toBe("closed")

    const broken = open({
      createTray: () => {
        throw new Error("no tray")
      },
    })
    expect(broken.close()).toBe("closed")
  })

  it("stays in the Dock of macOS until the app quits", () => {
    const { background, close, window } = open({ createTray: undefined, staysInDock: true })
    expect(close()).toBe("hidden")

    let prevented = false
    window.hidden = false
    window.fullScreen = true
    window.emit("close", {
      preventDefault: () => {
        prevented = true
      },
    })
    expect([prevented, window.fullScreen, window.hidden]).toEqual([true, false, false])
    window.emit("leave-full-screen")
    expect(window.hidden).toBe(true)

    background.leave()
    expect(close()).toBe("closed")
  })

  it("keeps the computer awake only while the setting is on", () => {
    const { background, blockers } = open()
    background.change({ preventSleep: true })
    background.change({ keepInTray: true })
    background.change({ preventSleep: false })
    expect(blockers).toEqual(["start prevent-app-suspension", "stop 1"])
  })

  it("applies the stored settings when the app opens again", () => {
    open().background.change({ keepInTray: true, preventSleep: true })
    const { background, trays, blockers } = open()
    expect(background.state()).toMatchObject({ keepInTray: true, preventSleep: true })
    expect(trays.created).toBe(1)
    expect(blockers).toEqual(["start prevent-app-suspension"])
  })

  it("ignores a damaged file and invalid changes", () => {
    writeFileSync(filePath, "{not json")
    const { background } = open()
    const off = { keepInTray: false, preventSleep: false, trayAvailable: true }
    expect(background.state()).toEqual(off)
    for (const change of [undefined, null, "on", { keepInTray: "yes", other: true }]) {
      expect(background.change(change)).toEqual(off)
    }
  })

  it("keeps the previous setting when the change cannot be saved", () => {
    const { background, trays } = open({ filePath: join(folder, "missing", "settings.json") })
    expect(() => background.change({ keepInTray: true })).toThrow()
    expect(background.state().keepInTray).toBe(false)
    expect(trays.created).toBe(0)
  })
})
