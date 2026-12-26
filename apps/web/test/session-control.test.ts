import { describe, expect, it } from "vitest"
import type { PromptTurn } from "../src/chat/send"
import {
  createRespondToRequest,
  createSessionControl,
  readControlBridge,
} from "../src/chat/session-control"

const TURN: PromptTurn = {
  providerId: "codex",
  model: "gpt-5",
  options: [{ id: "effort", value: "high" }],
  runtimeMode: "approval-required",
  interactionMode: "plan",
}

function refusal(code: string, message = `${code} message`) {
  return { ok: false, refusal: { code, message } }
}

function recordingSession(answer: (call: string) => unknown) {
  const calls: Array<{ method: string; args: unknown[] }> = []
  const record =
    (method: string) =>
    async (...args: unknown[]) => {
      calls.push({ method, args })
      return answer(method)
    }
  const session = {
    prompt: record("prompt"),
    interrupt: record("interrupt"),
    forceStop: record("forceStop"),
    queue: record("queue"),
    respond: record("respond"),
  }
  return { calls, bridge: readControlBridge({ session }) }
}

describe("readControlBridge", () => {
  it("reads nothing from a window without the bridge or with a partial session", () => {
    expect(readControlBridge(undefined)).toBeUndefined()
    expect(readControlBridge({})).toBeUndefined()
    expect(readControlBridge({ session: {} })).toBeUndefined()
    expect(readControlBridge({ session: { prompt: async () => ({}) } })).toBeUndefined()
  })
})

describe("the conversation a request belongs to", () => {
  it("travels with every request", async () => {
    const { calls, bridge } = recordingSession(() => ({ ok: true }))
    const control = createSessionControl(bridge, () => TURN, "new-1")
    await control.prompt("hola", "queue")
    await control.interrupt()
    await control.forceStop()
    await control.cancel("run-1")
    await createRespondToRequest(bridge, "new-1")("req-1", {
      kind: "decision",
      decision: "accept",
    })
    expect(calls.map(({ method, args }) => [method, args.at(-1)])).toEqual([
      ["prompt", expect.objectContaining({ dispatch: "queue", threadId: "new-1" })],
      ["interrupt", "new-1"],
      ["forceStop", "new-1"],
      ["queue", { action: "cancel", runId: "run-1", threadId: "new-1" }],
      ["respond", { requestId: "req-1", decision: "accept", threadId: "new-1" }],
    ])
  })
})

describe("createSessionControl", () => {
  it("answers unavailable for every request when there is no bridge", async () => {
    const control = createSessionControl(undefined, () => TURN)

    const answers = await Promise.all([
      control.prompt("hola", "queue"),
      control.interrupt(),
      control.forceStop(),
      control.promote("run-1"),
      control.edit("run-1", "nuevo"),
      control.cancel("run-1"),
      control.resume(),
    ])

    for (const answer of answers) expect(answer).toEqual({ ok: false, error: "unavailable" })
  })

  it("sends the current turn with the dispatch the composer chose", async () => {
    const { calls, bridge } = recordingSession(() => ({ ok: true, runId: "run-1" }))
    const control = createSessionControl(bridge, () => TURN)

    expect(await control.prompt("dirige", "steer")).toEqual({ ok: true })
    expect(await control.prompt("encola", "queue")).toEqual({ ok: true })

    const selection = { provider: "codex", model: "gpt-5", options: TURN.options }
    expect(calls).toEqual([
      {
        method: "prompt",
        args: [
          "dirige",
          undefined,
          {
            selection,
            runtimeMode: "approval-required",
            interactionMode: "plan",
            dispatch: "steer",
          },
        ],
      },
      {
        method: "prompt",
        args: [
          "encola",
          undefined,
          {
            selection,
            runtimeMode: "approval-required",
            interactionMode: "plan",
            dispatch: "queue",
          },
        ],
      },
    ])
  })

  it("sends a plain prompt without dispatch and without options when no turn is known", async () => {
    const { calls, bridge } = recordingSession(() => ({ ok: true }))
    const control = createSessionControl(bridge, () => undefined)

    await control.prompt("hola", "send")

    expect(calls).toEqual([{ method: "prompt", args: ["hola"] }])
  })

  it("maps each queue action to one bridge command", async () => {
    const { calls, bridge } = recordingSession(() => ({ ok: true }))
    const control = createSessionControl(bridge, () => TURN)

    await control.promote("run-1")
    await control.edit("run-2", "texto")
    await control.cancel("run-3")
    await control.resume()
    await control.interrupt()
    await control.forceStop()

    expect(calls).toEqual([
      { method: "queue", args: [{ action: "promote", runId: "run-1" }] },
      { method: "queue", args: [{ action: "edit", runId: "run-2", text: "texto" }] },
      { method: "queue", args: [{ action: "cancel", runId: "run-3" }] },
      { method: "queue", args: [{ action: "resume" }] },
      { method: "interrupt", args: [] },
      { method: "forceStop", args: [] },
    ])
  })

  it("maps refusals to the closest control error and keeps the message", async () => {
    const codes: Record<string, string> = {
      nothing_to_stop: "nothing_to_stop",
      steer_unsupported: "steer_unsupported",
      run_not_queued: "run_not_queued",
      run_not_found: "run_not_queued",
      no_session_running: "unavailable",
      backend_unreachable: "unavailable",
      malformed_request: "failed",
      something_else: "failed",
    }
    for (const [code, error] of Object.entries(codes)) {
      const { bridge } = recordingSession(() => refusal(code, "dicho"))
      const control = createSessionControl(bridge, () => TURN)

      expect(await control.interrupt()).toEqual({ ok: false, error, message: "dicho" })
      expect(await control.prompt("x", "steer")).toEqual({ ok: false, error, message: "dicho" })
      expect(await control.promote("run-1")).toEqual({ ok: false, error, message: "dicho" })
    }
  })

  it("turns a bridge that throws or answers nonsense into a failed result", async () => {
    const throwing = readControlBridge({
      session: {
        prompt: async () => {
          throw new Error("canal cerrado")
        },
        interrupt: async () => ({ odd: true }),
        forceStop: async () => ({ ok: true }),
        queue: async () => ({ ok: true }),
        respond: async () => ({ ok: true }),
      },
    })
    const control = createSessionControl(throwing, () => TURN)

    expect(await control.prompt("x", "queue")).toEqual({
      ok: false,
      error: "failed",
      message: "canal cerrado",
    })
    expect(await control.interrupt()).toEqual({ ok: false, error: "failed" })
  })
})

describe("createRespondToRequest", () => {
  it("sends a decision, answers and a cancel as the bridge's answer shapes", async () => {
    const { calls, bridge } = recordingSession(() => ({ ok: true }))
    const respond = createRespondToRequest(bridge)

    expect(await respond("req-1", { kind: "decision", decision: "accept" })).toEqual({ ok: true })
    expect(await respond("req-2", { kind: "answers", answers: { q: ["a"] } })).toEqual({ ok: true })
    expect(await respond("req-3", { kind: "cancel" })).toEqual({ ok: true })

    expect(calls).toEqual([
      { method: "respond", args: [{ requestId: "req-1", decision: "accept" }] },
      { method: "respond", args: [{ requestId: "req-2", answers: { q: ["a"] } }] },
      { method: "respond", args: [{ requestId: "req-3", decision: "cancel" }] },
    ])
  })

  it("keeps request_not_live and already_resolved and fails everything else", async () => {
    for (const [code, error] of [
      ["request_not_live", "request_not_live"],
      ["already_resolved", "already_resolved"],
      ["invalid_response", "failed"],
      ["malformed_request", "failed"],
    ]) {
      const respond = createRespondToRequest(recordingSession(() => refusal(code as string)).bridge)

      expect(await respond("req-1", { kind: "cancel" })).toEqual({ ok: false, error })
    }
  })

  it("fails without a bridge, when the bridge throws and when the answer is unreadable", async () => {
    const throwing = readControlBridge({
      session: {
        prompt: async () => ({ ok: true }),
        interrupt: async () => ({ ok: true }),
        forceStop: async () => ({ ok: true }),
        queue: async () => ({ ok: true }),
        respond: async () => {
          throw new Error("canal cerrado")
        },
      },
    })

    expect(await createRespondToRequest(undefined)("r", { kind: "cancel" })).toEqual({
      ok: false,
      error: "failed",
    })
    expect(await createRespondToRequest(throwing)("r", { kind: "cancel" })).toEqual({
      ok: false,
      error: "failed",
    })
    const odd = createRespondToRequest(recordingSession(() => ({ odd: true })).bridge)
    expect(await odd("r", { kind: "cancel" })).toEqual({ ok: false, error: "failed" })
  })
})

describe("attachments of a message sent while a turn runs", () => {
  const file = { filename: "a.png", mediaType: "image/png", url: "data:image/png;base64,aGk=" }

  it("travel when the message is queued and when it steers", async () => {
    const { calls, bridge } = recordingSession(() => ({ ok: true }))
    const control = createSessionControl(bridge, () => TURN)

    await control.prompt("uno", "queue", [file])
    await control.prompt("dos", "steer", [file])

    expect(calls.map((call) => call.args[1])).toEqual([
      [{ name: "a.png", mimeType: "image/png", data: "aGk=" }],
      [{ name: "a.png", mimeType: "image/png", data: "aGk=" }],
    ])
  })

  it("answer a readable refusal and send nothing when a file cannot travel", async () => {
    const { calls, bridge } = recordingSession(() => ({ ok: true }))
    const control = createSessionControl(bridge, () => TURN)

    const result = await control.prompt("uno", "queue", [{ ...file, mediaType: "video/mp4" }])

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("no se admite") })
    expect(calls).toEqual([])
  })
})
