import { describe, expect, it } from "vitest"

import { toPromptAttachments } from "../src/chat/attachments"
import {
  canSend,
  EMPTY_PROMPT_MESSAGE,
  isSubmitKey,
  NO_BRIDGE_MESSAGE,
  NO_SESSION_MESSAGE,
  type PromptBridge,
  type PromptTurn,
  promptOptionsOf,
  readPromptBridge,
  sendPrompt,
  turnNote,
} from "../src/chat/send"

/**
 * Sending, proved without a DOM.
 *
 * The composer's own rendering is a one-line binding of what is asserted here, which is the half
 * that decides anything: whether a text may be sent, what one submit does when the window has no
 * prompt bridge / no session / a session that answers, and what the person is told in each case.
 *
 * The bridge is mirrored from `apps/desktop/src/session-prompt.ts` the same way `chat-live.test.ts`
 * mirrors the follow: a fake that records what it was asked, so "nothing was sent" is observed
 * rather than assumed.
 */

interface Recorded {
  readonly sent: string[]
}

function fakeBridge(answer: (text: string) => unknown): {
  readonly bridge: PromptBridge
  readonly recorded: Recorded
} {
  const recorded: Recorded = { sent: [] }
  return {
    recorded,
    bridge: {
      async prompt(text: string) {
        recorded.sent.push(text)
        return answer(text) as never
      },
    },
  }
}

const COMPLETED = {
  ok: true as const,
  stopReason: "end_turn",
  usage: { tokens: 1200, costUsd: 0.02 },
}

const REFUSED_NO_SESSION = {
  ok: false as const,
  refusal: {
    code: "no_session_running" as const,
    message: "no session is running: the backend has not started",
  },
}

describe("attachments", () => {
  const PNG = {
    filename: "foto.png",
    mediaType: "image/png",
    url: "data:image/png;base64,aGVsbG8=",
  }
  const NOTE = {
    filename: "nota.txt",
    mediaType: "text/plain",
    url: "data:text/plain;base64,aG9sYQ==",
  }

  function attachmentBridge(answer: unknown = COMPLETED) {
    const calls: unknown[][] = []
    const bridge: PromptBridge = {
      async prompt(...args: unknown[]) {
        calls.push(args)
        return answer as never
      },
    }
    return { bridge, calls }
  }

  it("converts a data URL file into name, mimeType and the bare base64", () => {
    expect(toPromptAttachments([PNG, NOTE])).toEqual([
      { name: "foto.png", mimeType: "image/png", data: "aGVsbG8=" },
      { name: "nota.txt", mimeType: "text/plain", data: "aG9sYQ==" },
    ])
  })

  it("rejects a file whose url is not a base64 data URL", () => {
    expect(() => toPromptAttachments([{ ...PNG, url: "blob:http://x/1" }])).toThrow(/foto\.png/u)
  })

  it("sends the attachments to the bridge along with the verbatim text", async () => {
    const { bridge, calls } = attachmentBridge()

    const answer = await sendPrompt(bridge, "  mira  ", [PNG])

    expect(calls).toEqual([
      ["  mira  ", [{ name: "foto.png", mimeType: "image/png", data: "aGVsbG8=" }]],
    ])
    expect(answer).toEqual({ ok: true, note: turnNote(COMPLETED) })
  })

  it("calls the bridge exactly as before when there are no files", async () => {
    const { bridge, calls } = attachmentBridge()

    await sendPrompt(bridge, "hola")
    await sendPrompt(bridge, "hola", [])

    expect(calls).toEqual([["hola"], ["hola"]])
  })

  it("passes the attachments through the structurally read window bridge", async () => {
    const seen: unknown[][] = []
    const session = {
      async prompt(...args: unknown[]) {
        seen.push(args)
        return COMPLETED
      },
    }

    await sendPrompt(readPromptBridge({ session }), "hola", [NOTE])
    await sendPrompt(readPromptBridge({ session }), "solo texto")

    expect(seen).toEqual([
      ["hola", [{ name: "nota.txt", mimeType: "text/plain", data: "aG9sYQ==" }]],
      ["solo texto"],
    ])
  })

  it("surfaces a bridge rejection as the send error", async () => {
    const rejecting: PromptBridge = {
      prompt() {
        return Promise.reject(new Error("attachment too large: foto.png"))
      },
    }

    const answer = await sendPrompt(rejecting, "hola", [PNG])

    expect(answer).toEqual({ ok: false, message: "El envío falló: attachment too large: foto.png" })
  })

  it("refuses unreadable files without asking the bridge", async () => {
    const { bridge, calls } = attachmentBridge()

    const answer = await sendPrompt(bridge, "hola", [{ ...PNG, url: "blob:http://x/1" }])

    expect(calls).toEqual([])
    expect(answer.ok).toBe(false)
  })
})

describe("whether a text may be sent", () => {
  it("sends only a non-blank text", () => {
    expect(canSend("hola")).toBe(true)
    expect(canSend("  hola  ")).toBe(true)
    expect(canSend("")).toBe(false)
    expect(canSend("   \n\t ")).toBe(false)
  })

  it("sends on Enter alone, and never while a modifier or an IME composition is in play", () => {
    const key = (over: Record<string, unknown>) => ({
      key: "Enter",
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      isComposing: false,
      ...over,
    })

    expect(isSubmitKey(key({}))).toBe(true)
    // Shift+Enter is a newline in t3code's composer, and a typed Enter outside composition.
    expect(isSubmitKey(key({ shiftKey: true }))).toBe(false)
    expect(isSubmitKey(key({ ctrlKey: true }))).toBe(false)
    expect(isSubmitKey(key({ metaKey: true }))).toBe(false)
    expect(isSubmitKey(key({ altKey: true }))).toBe(false)
    expect(isSubmitKey(key({ isComposing: true }))).toBe(false)
    expect(isSubmitKey(key({ key: "a" }))).toBe(false)
  })
})

describe("the bridge the window hands over", () => {
  it("reads exactly one object with one prompt function, and nothing else", () => {
    const bridge = { prompt: () => Promise.resolve(COMPLETED) }
    expect(readPromptBridge({ session: bridge })).toBeDefined()

    expect(readPromptBridge(undefined)).toBeUndefined()
    expect(readPromptBridge({})).toBeUndefined()
    expect(readPromptBridge({ session: {} })).toBeUndefined()
    expect(readPromptBridge({ session: { prompt: "no" } })).toBeUndefined()
    expect(readPromptBridge("session")).toBeUndefined()
    expect(readPromptBridge(null)).toBeUndefined()
  })

  it("keeps the bridge's own `this`, so the method is not detached from what it reads", async () => {
    const session = {
      base: "hola",
      async prompt(text: string) {
        return { ...COMPLETED, stopReason: `${this.base}:${text}` }
      },
    }

    const bridge = readPromptBridge({ session })
    const answer = await sendPrompt(bridge, "mundo")

    // A detached method would read `base` off nothing; the reported reason proves it did not.
    expect(answer).toEqual({
      ok: true,
      note: turnNote({ stopReason: "hola:mundo", usage: COMPLETED.usage }),
    })
  })
})

describe("one submit", () => {
  it("sends the text verbatim and reports the turn's own outcome", async () => {
    const { bridge, recorded } = fakeBridge(() => COMPLETED)

    const answer = await sendPrompt(bridge, "  hola  ")

    // Verbatim: the composer's field is the only place the text was ever accepted, so nothing here
    // may trim what the person typed down to a different message.
    expect(recorded.sent).toEqual(["  hola  "])
    expect(answer).toEqual({ ok: true, note: turnNote(COMPLETED) })
    expect(turnNote(COMPLETED)).toBe("Turno completado (end_turn) · 1200 tokens")
  })

  it("refuses a blank text without asking the session, so nothing is sent", async () => {
    const { bridge, recorded } = fakeBridge(() => COMPLETED)

    for (const blank of ["", "   ", "\n\t"]) {
      const answer = await sendPrompt(bridge, blank)

      expect(answer).toEqual({ ok: false, message: EMPTY_PROMPT_MESSAGE })
    }
    expect(recorded.sent).toEqual([])
  })

  it("refuses legibly when the window has no prompt bridge at all", async () => {
    const answer = await sendPrompt(undefined, "hola")

    expect(answer).toEqual({ ok: false, message: NO_BRIDGE_MESSAGE })
    expect(NO_BRIDGE_MESSAGE).toMatch(/no (tiene|puede)/u)
  })

  it("answers `no_session_running` in the window's own words, not the backend's", async () => {
    const { bridge } = fakeBridge(() => REFUSED_NO_SESSION)

    const answer = await sendPrompt(bridge, "hola")

    expect(answer).toEqual({ ok: false, message: NO_SESSION_MESSAGE })
    // The backend's sentence is English and internal; the window says it in Spanish instead.
    expect(NO_SESSION_MESSAGE).not.toContain("backend")
  })

  it("hands back any other refusal exactly as the session worded it", async () => {
    const { bridge } = fakeBridge(() => ({
      ok: false,
      refusal: { code: "turn_in_progress", message: "the turn is already running" },
    }))

    expect(await sendPrompt(bridge, "hola")).toEqual({
      ok: false,
      message: "the turn is already running",
    })
  })

  it("turns a bridge that throws into a refusal instead of an exception", async () => {
    const broken: PromptBridge = {
      prompt() {
        throw new Error("channel closed")
      },
    }

    const answer = await sendPrompt(broken, "hola")

    expect(answer).toEqual({ ok: false, message: "El envío falló: channel closed" })
  })

  it("turns an answer it cannot read into a refusal, never into a success", async () => {
    const { bridge } = fakeBridge(() => ({ odd: true }))

    const answer = await sendPrompt(bridge, "hola")

    expect(answer).toEqual({
      ok: false,
      message: "El envío falló: la sesión contestó algo que esta ventana no puede leer.",
    })
  })
})

describe("the selection each prompt carries", () => {
  const TURN: PromptTurn = {
    providerId: "claude",
    model: "claude-opus-5-5",
    options: [{ id: "effort", value: "high" }],
    runtimeMode: "full-access",
    interactionMode: "default",
  }

  function recordingSession() {
    const seen: unknown[][] = []
    const session = {
      async prompt(...args: unknown[]) {
        seen.push(args)
        return COMPLETED
      },
    }
    return { seen, bridge: readPromptBridge({ session }) }
  }

  const OPTIONS = {
    selection: {
      provider: "claude",
      model: "claude-opus-5-5",
      options: [{ id: "effort", value: "high" }],
    },
    runtimeMode: "full-access",
    interactionMode: "default",
  }

  it("sends the turn as the options the desktop bridge accepts", async () => {
    const { seen, bridge } = recordingSession()

    await sendPrompt(bridge, "hola", [], TURN)

    expect(seen).toEqual([["hola", undefined, OPTIONS]])
    const body = seen[0]?.[2] as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(["interactionMode", "runtimeMode", "selection"])
  })

  it("sends interactionMode plan when the plan toggle is on, and default otherwise", async () => {
    const { seen, bridge } = recordingSession()

    await sendPrompt(bridge, "planifica", [], { ...TURN, interactionMode: "plan" })
    await sendPrompt(bridge, "hazlo", [], TURN)

    expect(seen.map((args) => (args[2] as { interactionMode: string }).interactionMode)).toEqual([
      "plan",
      "default",
    ])
  })

  it("names the provider by id inside the selection for any provider", () => {
    expect(promptOptionsOf({ ...TURN, providerId: "codex", model: "gpt-5" })).toEqual({
      ...OPTIONS,
      selection: { provider: "codex", model: "gpt-5", options: OPTIONS.selection.options },
    })
  })

  it("carries a non-default instanceId in the selection and omits it for the default instance", () => {
    expect(promptOptionsOf({ ...TURN, instanceId: "claude_personal" }).selection).toEqual({
      provider: "claude",
      instanceId: "claude_personal",
      model: TURN.model,
      options: TURN.options,
    })
    expect(promptOptionsOf(TURN).selection).not.toHaveProperty("instanceId")
    expect(promptOptionsOf({ ...TURN, instanceId: undefined }).selection).not.toHaveProperty(
      "instanceId",
    )
  })

  it("carries the client only when the conversation starts with one", () => {
    expect(promptOptionsOf(TURN)).not.toHaveProperty("clientId")
    expect(promptOptionsOf({ ...TURN, clientId: "client-1" }).clientId).toBe("client-1")
  })

  it("adds the dispatch only when one is given", () => {
    expect(promptOptionsOf(TURN)).not.toHaveProperty("dispatch")
    expect(promptOptionsOf(TURN, "queue")).toHaveProperty("dispatch", "queue")
    expect(promptOptionsOf(TURN, "steer")).toHaveProperty("dispatch", "steer")
  })

  it("keeps the attachments beside the selection", async () => {
    const { seen, bridge } = recordingSession()
    const NOTE = { filename: "n.txt", mediaType: "text/plain", url: "data:text/plain;base64,aA==" }

    await sendPrompt(bridge, "hola", [NOTE], TURN)

    expect(seen).toEqual([
      ["hola", [{ name: "n.txt", mimeType: "text/plain", data: "aA==" }], OPTIONS],
    ])
  })
})

describe("files a message cannot carry", () => {
  const png = "data:image/png;base64,aGk="

  it("says in Spanish which file is refused and why", () => {
    const exe = { filename: "a.exe", mediaType: "application/x-msdownload", url: png }
    expect(() => toPromptAttachments([exe])).toThrow("el tipo de «a.exe» no se admite")
    const big = {
      filename: "b.png",
      mediaType: "image/png",
      url: `data:image/png;base64,${"A".repeat(7 * 1024 * 1024)}`,
    }
    expect(() => toPromptAttachments([big])).toThrow("«b.png» supera el máximo de 5 MB")
    const small = { filename: "c.png", mediaType: "image/png", url: png }
    expect(() => toPromptAttachments(Array.from({ length: 11 }, () => small))).toThrow(
      "como máximo 10 adjuntos",
    )
  })

  it("accepts Markdown even when the system reports no type for it", () => {
    expect(
      toPromptAttachments([{ filename: "notas.md", mediaType: "", url: "data:;base64,aGk=" }]),
    ).toEqual([{ name: "notas.md", mimeType: "text/markdown", data: "aGk=" }])
  })
})
