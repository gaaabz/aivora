import { EventEmitter } from "node:events"
import type { BrowserPageDialog } from "@aivora/contracts"
import type { WebContents } from "electron"
import { describe, expect, it, vi } from "vitest"
import { watchDialogs } from "../src/browser-dialogs.ts"

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5))

function fakeContents() {
  const sent: unknown[] = []
  let enabled = false
  const session = Object.assign(new EventEmitter(), {
    isAttached: () => true,
    attach: () => {},
    sendCommand: async (method: string, params: unknown) => {
      sent.push([method, params])
      if (method === "Page.enable") enabled = true
      else if (!enabled) throw new Error("No dialog is showing")
      return {}
    },
  })
  const contents = Object.assign(new EventEmitter(), {
    debugger: session,
    isDestroyed: () => false,
  })
  const native = vi.fn()
  contents.on("-cancel-dialogs", native)
  const open = (type: string, message: string) =>
    enabled && session.emit("message", {}, "Page.javascriptDialogOpening", { type, message })
  return { contents: contents as unknown as WebContents, session, sent, native, open }
}

describe("the dialogs of the browser", () => {
  it.each([
    ["alert", true],
    ["confirm", false],
    ["prompt", false],
    ["beforeunload", false],
  ])("answers %s and closes the window that Electron opened for it", async (type, accept) => {
    const page = fakeContents()
    const seen: BrowserPageDialog[] = []
    const release = watchDialogs(page.contents, (dialog) => seen.push(dialog))
    page.open(type, "x".repeat(900))
    await tick()
    expect(seen).toEqual([{ type, message: "x".repeat(500) }])
    expect(page.sent).toEqual([
      ["Page.enable", undefined],
      ["Page.handleJavaScriptDialog", { accept }],
    ])
    expect(page.native).toHaveBeenCalledOnce()
    release()
  })

  it("leaves a dialog to the person once the job ended", async () => {
    const page = fakeContents()
    const seen = vi.fn()
    const release = watchDialogs(page.contents, seen)
    release()
    page.open("confirm", "¿Seguir?")
    await tick()
    expect(page.session.listenerCount("message")).toBe(0)
    expect(seen).not.toHaveBeenCalled()
    expect(page.native).not.toHaveBeenCalled()
    expect(page.sent).toHaveLength(1)
  })
})
