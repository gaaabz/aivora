import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { type ConnectionState, createConnection, isOutdated } from "../src/remote/connection"
import { ConnectionNoticeView } from "../src/remote/connection-notice"
import { visibleArea } from "../src/remote/keyboard"

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

function connect(...answers: ConnectionState[]) {
  const probe = vi.fn(async () => answers.shift() ?? "connected")
  const onBack = vi.fn()
  const connection = createConnection({ probe, onBack, confirmMs: 100, retryMs: 1000 })
  return { connection, probe, onBack }
}

describe("the connection with the PC", () => {
  it("does not take one lost request for a PC that is off", async () => {
    const { connection, probe } = connect("offline", "connected")
    void connection.check()
    await vi.advanceTimersByTimeAsync(100)
    expect(probe).toHaveBeenCalledTimes(2)
    expect(connection.getSnapshot()).toBe("connected")
    await vi.advanceTimersByTimeAsync(5000)
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it("keeps asking while the PC is off and recovers alone", async () => {
    const { connection, onBack } = connect("offline", "offline", "offline")
    const seen: ConnectionState[] = []
    connection.subscribe(() => seen.push(connection.getSnapshot()))
    void connection.check()
    await vi.advanceTimersByTimeAsync(100)
    expect(seen).toEqual(["offline"])
    await vi.advanceTimersByTimeAsync(1000)
    expect(onBack).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(connection.getSnapshot()).toBe("connected")
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it("recovers at once with the button, and asks once however many ask", async () => {
    const { connection, probe, onBack } = connect("offline", "offline")
    void connection.check()
    await vi.advanceTimersByTimeAsync(100)
    await Promise.all([connection.check(), connection.check()])
    expect(connection.getSnapshot()).toBe("connected")
    expect(probe).toHaveBeenCalledTimes(3)
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it("knows when the PC serves another version", () => {
    const page = '<script type="module" src="/assets/index-new.js"></script>'
    expect(isOutdated("/assets/index-old.js", page)).toBe(true)
    expect(isOutdated("/assets/index-new.js", page)).toBe(false)
    expect(isOutdated("/assets/index-old.js", undefined)).toBe(false)
    expect(isOutdated(undefined, page)).toBe(false)
  })
})

describe("the notice", () => {
  const render = (state: ConnectionState, busy = false): string =>
    renderToStaticMarkup(
      createElement(ConnectionNoticeView, { state, busy, onAction: () => undefined }),
    )

  it("says that the PC does not answer and offers to try again", () => {
    expect(render("offline")).toContain("Tu PC no responde")
    expect(render("offline")).toContain("Reintentar")
    expect(render("offline", true)).toContain("disabled")
  })

  it("asks to reload after an update, and says nothing when all is well", () => {
    expect(render("outdated")).toContain("Recargar")
    expect(render("outdated")).not.toContain("Tu PC no responde")
    expect(render("connected")).not.toContain("<button")
  })
})

describe("the visible part of the screen", () => {
  it("ends where the keyboard starts", () => {
    const phone = { height: 400, offsetTop: 60, scale: 1 }
    expect(visibleArea(740, phone)).toEqual({ height: 400, top: 60, keyboard: true })
    expect(visibleArea(740, { ...phone, height: 690, offsetTop: 0 })?.keyboard).toBe(false)
  })

  it("stays as it was while the person zooms", () => {
    expect(visibleArea(740, { height: 300, offsetTop: 0, scale: 2 })).toBeUndefined()
  })
})
