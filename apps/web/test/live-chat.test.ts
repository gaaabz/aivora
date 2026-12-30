import type { ProviderEvent, TurnItem } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { selectOption } from "../src/chat/approval-card"
import { Composer } from "../src/chat/composer"
import { submitComposer } from "../src/chat/composer-submit"
import {
  type LiveChat,
  LiveChatContext,
  liveTurnSource,
  liveWiring,
  turnSnapshotOf,
} from "../src/chat/live-chat"
import {
  LISTENING,
  type LiveListening,
  listenToSession,
  readSessionBridge,
  type SessionFrame,
  sourceOf,
  withAnswer,
} from "../src/chat/live-session"
import { Messages } from "../src/chat/messages"
import { NewChatProvider } from "../src/chat/new-chat-context"
import { type PromptTurn, readPromptBridge } from "../src/chat/send"
import { readControlBridge } from "../src/chat/session-control"
import { createRequestResponder } from "../src/chat/use-request-responder"
import { createTurnActions } from "../src/chat/use-turn-controls"
import { ConversationProvider } from "../src/layout/conversation-context"
import { ViewProvider } from "../src/layout/view-context"

const AT = "2026-01-01T10:00:00.000Z"
const LATER = "2026-01-01T10:00:20.000Z"

const TURN: PromptTurn = {
  providerId: "claude",
  model: "claude-sonnet-4-5",
  options: [],
  runtimeMode: "full-access",
  interactionMode: "default",
}

function itemOf(fields: Record<string, unknown>): TurnItem {
  return {
    runId: "run-1",
    status: "completed",
    startedAt: AT,
    completedAt: null,
    updatedAt: AT,
    ...fields,
  } as TurnItem
}

function createDouble() {
  let push: ((frame: SessionFrame) => void) | undefined
  let seq = 0
  const session = {
    follow: vi.fn(async (onFrame: (frame: SessionFrame) => void) => {
      push = onFrame
      return { ok: true as const }
    }),
    stop: vi.fn(async () => undefined),
    prompt: vi.fn(async () => ({ ok: true, sessionId: "s-1" })),
    interrupt: vi.fn(async () => ({ ok: true })),
    forceStop: vi.fn(async () => ({ ok: true })),
    queue: vi.fn(async () => ({ ok: true })),
    respond: vi.fn(async () => ({ ok: true })),
  }
  const aivora = { session }
  let listening: LiveListening = LISTENING
  listenToSession(readSessionBridge(aivora), (update) => {
    listening = update(listening)
  })
  const emit = (event: Omit<ProviderEvent, "seq">): void => {
    seq += 1
    push?.({ type: "provider-event", event: { ...event, seq } as ProviderEvent })
  }
  const run = (status: string, updatedAt = AT): void => {
    emit({ type: "run.updated", run: { id: "run-1", status, updatedAt } } as Omit<
      ProviderEvent,
      "seq"
    >)
  }
  const upsert = (fields: Record<string, unknown>): void => {
    emit({ type: "item.upserted", item: itemOf(fields) } as Omit<ProviderEvent, "seq">)
  }
  const wiring = liveWiring(readControlBridge(aivora), () => undefined)
  const chat = (): LiveChat => ({
    source: sourceOf(listening),
    asking: listening.asking,
    provider: listening.provider,
    respond: wiring.respond,
  })
  return { session, aivora, emit, run, upsert, wiring, chat }
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function renderLive(chat: LiveChat): string {
  return renderToStaticMarkup(
    createElement(
      ConversationProvider,
      { initialConversationId: "live-thread" },
      createElement(
        NewChatProvider,
        null,
        createElement(LiveChatContext.Provider, { value: chat }, createElement(Messages)),
      ),
    ),
  )
}

describe("live chat", () => {
  it("draws streamed provider events with the provider timeline", async () => {
    const double = createDouble()
    await settle()
    double.run("running")
    double.upsert({
      id: "u1",
      ordinal: 1,
      type: "user_message",
      text: "Hola",
      inputIntent: "turn_start",
    })
    double.upsert({
      id: "r1",
      ordinal: 2,
      type: "reasoning",
      text: "Leo el pedido",
      streaming: true,
      status: "running",
    })
    double.upsert({
      id: "a1",
      ordinal: 3,
      type: "assistant_message",
      text: "",
      streaming: true,
      status: "running",
    })
    double.emit({ type: "item.delta", itemId: "a1", delta: "Uno, " } as Omit<ProviderEvent, "seq">)
    double.emit({ type: "item.delta", itemId: "a1", delta: "dos." } as Omit<ProviderEvent, "seq">)

    const streaming = renderLive(double.chat())
    expect(streaming).toContain('data-slot-name="provider-timeline"')
    expect(streaming).toContain("Hola")
    expect(streaming).toContain("Pensando")
    expect(streaming).toContain("Uno, dos.")
    expect(streaming).toContain('data-slot-name="cursor"')

    double.upsert({
      id: "r1",
      ordinal: 2,
      type: "reasoning",
      text: "Leo el pedido",
      streaming: false,
    })
    double.upsert({
      id: "c1",
      ordinal: 4,
      type: "command_execution",
      command: "pnpm test",
      output: "ok\n",
      exitCode: 0,
    })
    double.upsert({
      id: "a1",
      ordinal: 5,
      type: "assistant_message",
      text: "Uno, dos.",
      streaming: false,
    })
    double.run("completed", LATER)

    const done = renderLive(double.chat())
    expect(done).toContain("Uno, dos.")
    expect(done).not.toContain("Ejecutó 1 comando")
    expect(done).toContain('aria-expanded="false"')
    expect(done).toContain("Trabajó durante 20 s")
    expect(done).not.toContain('data-slot-name="cursor"')
    expect(done).not.toContain('data-slot-name="typing"')
  })

  it("shows the approval card and answers through the bridge", async () => {
    const double = createDouble()
    await settle()
    double.run("waiting")
    const options = [
      { decision: "decline", label: "Decline" },
      { decision: "accept", label: "Accept" },
    ] as const
    double.upsert({
      id: "ap1",
      ordinal: 1,
      type: "approval_request",
      requestId: "req-1",
      requestKind: "command",
      prompt: "pnpm install",
      reason: "Instalar dependencias",
      options,
      live: true,
      status: "waiting",
    })

    const html = renderLive(double.chat())
    expect(html).toContain("Aprobación de comando")
    expect(html).toContain("pnpm install")

    const responder = createRequestResponder({ requestId: "req-1", respond: double.chat().respond })
    await selectOption(responder.submit, options[1])
    expect(double.session.respond).toHaveBeenCalledWith({ requestId: "req-1", decision: "accept" })
    expect(responder.getState().phase).toBe("resolved")
  })

  it("stops a running turn through interrupt and follows the run state", async () => {
    const double = createDouble()
    await settle()
    double.run("running")
    const source = liveTurnSource(double.chat(), double.wiring.control)
    expect(source?.snapshot.activeRunId).toBe("run-1")

    const actions = createTurnActions(source?.control)
    expect(actions.stopper.stop()).toBe(true)
    await settle()
    expect(double.session.interrupt).toHaveBeenCalledTimes(1)

    const thread = {
      id: "main",
      title: "uno",
      status: "completed",
      providerId: "claude",
      instanceId: "claude",
      updatedAt: null,
      backgroundWork: true,
    } as const
    const idle = { ...double.chat(), threads: [thread] }
    const backgroundOf = (threadId: string) =>
      liveTurnSource(idle, double.wiring.control, undefined, threadId)?.snapshot.backgroundWork
    expect(backgroundOf("main")).toBe(true)
    expect(backgroundOf("new-1")).toBe(false)

    double.run("interrupted", LATER)
    expect(liveTurnSource(double.chat(), double.wiring.control)?.snapshot.activeRunId).toBeNull()
    actions.stopper.dispose()
  })

  it("sends the composer text with the picker selection", async () => {
    const double = createDouble()
    await settle()
    const effects = {
      begin: vi.fn(),
      abort: vi.fn(),
      appendLocal: vi.fn(),
      clear: vi.fn(),
      restore: vi.fn(),
      setStatus: vi.fn(),
    }
    await submitComposer("Hola", readPromptBridge(double.aivora), effects, [], TURN)
    expect(double.session.prompt).toHaveBeenCalledWith("Hola", undefined, {
      selection: { provider: "claude", model: "claude-sonnet-4-5", options: [] },
      runtimeMode: "full-access",
      interactionMode: "default",
    })
    expect(effects.appendLocal).not.toHaveBeenCalled()
  })

  it("queues with the turn the composer handed over", async () => {
    const double = createDouble()
    await settle()
    double.run("running")
    let current: PromptTurn | undefined
    const wiring = liveWiring(readControlBridge(double.aivora), () => current)
    const live = liveTurnSource(double.chat(), wiring.control, (turn) => {
      current = turn
    })
    expect(live).not.toBeNull()
    live?.setTurn?.(TURN)
    await live?.control.prompt("Luego", "queue")
    expect(double.session.prompt).toHaveBeenCalledWith("Luego", undefined, {
      selection: { provider: "claude", model: "claude-sonnet-4-5", options: [] },
      runtimeMode: "full-access",
      interactionMode: "default",
      dispatch: "queue",
    })
  })

  it("lists queued runs and steer support from the provider state", () => {
    const snapshot = turnSnapshotOf({
      ...LISTENING.provider,
      items: [
        itemOf({
          id: "u2",
          runId: "run-2",
          ordinal: 1,
          type: "user_message",
          text: "Después",
          inputIntent: "queued_turn",
        }),
      ],
      runs: {
        "run-1": { id: "run-1", status: "running", startedAt: AT, endedAt: null },
        "run-2": { id: "run-2", status: "queued", startedAt: AT, endedAt: null },
      },
      runOrder: ["run-1", "run-2"],
    })
    expect(snapshot.activeRunId).toBe("run-1")
    expect(snapshot.queue).toEqual([{ runId: "run-2", text: "Después", position: 1 }])
    expect(snapshot.supportsSteer).toBe(false)
  })

  it("says above the composer why the chats could not be loaded", () => {
    const renderComposer = (code: "no_session_running" | "backend_unreachable"): string => {
      const listening = withAnswer(LISTENING, { ok: false, refusal: { code, message: "raw" } })
      const chat: LiveChat = {
        source: sourceOf(listening),
        asking: listening.asking,
        provider: listening.provider,
        respond: async () => ({ ok: false, error: "request_not_live" }),
      }
      return renderToStaticMarkup(
        createElement(
          ConversationProvider,
          { initialConversationId: null },
          createElement(
            NewChatProvider,
            null,
            createElement(
              ViewProvider,
              null,
              createElement(LiveChatContext.Provider, { value: chat }, createElement(Composer)),
            ),
          ),
        ),
      )
    }
    const failed = renderComposer("backend_unreachable")
    expect(failed).toContain('role="alert"')
    expect(failed).toContain("No se pudo conectar con el servicio de Aivora.")
    expect(renderComposer("no_session_running")).not.toContain('role="alert"')
  })

  it("draws no invented conversation without a bridge", () => {
    const html = renderToStaticMarkup(
      createElement(
        ConversationProvider,
        null,
        createElement(NewChatProvider, null, createElement(Messages)),
      ),
    )
    expect(html).not.toContain('data-slot-name="provider-timeline"')
    expect(html).not.toMatch(/is-user|is-assistant/)
    const fixture = { source: sourceOf(LISTENING), asking: false, provider: LISTENING.provider }
    expect(liveTurnSource(fixture, undefined)).toBeNull()
  })
})
