import type { Client, ProviderStatus, SessionThreadSummary } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import {
  COMPOSER_HINT,
  Composer,
  type ComposerPicker,
  ComposerView,
  type ComposerViewProps,
  composerPickHandler,
  composerPlaceholder,
  conversationClient,
  promptTurn,
} from "../src/chat/composer"
import {
  type ComposerEffects,
  type ComposerStatus,
  IDLE,
  newThreadId,
  SENDING,
  submitComposer,
} from "../src/chat/composer-submit"
import { MessageListView } from "../src/chat/messages"
import { type ChatSelection, NO_PROVIDER_MESSAGE } from "../src/chat/model-picker"
import { NewChatProvider, withLocalMessage } from "../src/chat/new-chat-context"
import {
  NO_SESSION_MESSAGE,
  type PromptBridge,
  type PromptOutcome,
  turnNote,
} from "../src/chat/send"
import { ClientsProvider } from "../src/clients/clients-context"
import { AppLayout } from "../src/layout/app-layout"
import { ConversationProvider } from "../src/layout/conversation-context"
import { ViewProvider } from "../src/layout/view-context"
import { CLIENTS } from "./clients-fixture"

const [first, second] = CLIENTS
if (first === undefined || second === undefined) throw new Error("fixture needs two clients")

const COMPLETED = {
  ok: true as const,
  stopReason: "end_turn",
  usage: { tokens: 1200, costUsd: 0.02 },
}

function fakeBridge(answer: PromptOutcome): { bridge: PromptBridge; sent: string[] } {
  const sent: string[] = []
  return {
    sent,
    bridge: {
      async prompt(text: string) {
        sent.push(text)
        return answer
      },
    },
  }
}

function fakeEffects(): { effects: ComposerEffects; calls: string[]; statuses: ComposerStatus[] } {
  const calls: string[] = []
  const statuses: ComposerStatus[] = []
  return {
    calls,
    statuses,
    effects: {
      begin: () => calls.push("begin"),
      abort: () => calls.push("abort"),
      appendLocal: (text) => calls.push(`local:${text}`),
      clear: () => calls.push("clear"),
      restore: (text) => calls.push(`restore:${text}`),
      setStatus: (status) => statuses.push(status),
    },
  }
}

const CLAUDE: ProviderStatus = {
  id: "claude",
  instanceId: "claude",
  continuationKey: "claude:home:/home/user/.claude",
  displayName: "Claude",
  enabled: true,
  installed: true,
  version: "2.1.332",
  status: "ready",
  auth: "authenticated",
  models: [
    {
      slug: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      optionDescriptors: [
        {
          type: "select",
          id: "effort",
          label: "Reasoning",
          options: [
            { id: "medium", label: "Medium", isDefault: true },
            { id: "high", label: "High" },
          ],
        },
      ],
    },
  ],
  supportedRuntimeModes: [],
  reportsContextWindow: true,
  checkedAt: "2026-12-05T00:00:00Z",
}

const OPUS_HIGH: ChatSelection = {
  providerId: "claude",
  model: "claude-opus-5-5",
  options: [{ id: "effort", value: "high" }],
  runtimeMode: "full-access",
  interactionMode: "default",
}

const PICKER: ComposerPicker = {
  providers: [CLAUDE],
  selection: OPUS_HIGH,
  lock: null,
  onChange: () => undefined,
}

function renderComposerView(
  props: Pick<ComposerViewProps, "draft" | "client" | "status"> & Partial<ComposerViewProps>,
): string {
  return renderToStaticMarkup(
    createElement(
      ConversationProvider,
      null,
      createElement(ComposerView, {
        clients: CLIENTS,
        onDraft: () => undefined,
        onSubmit: async () => true,
        onPickClient: () => undefined,
        ...props,
      }),
    ),
  )
}

function renderView(
  draft: string,
  client: Client | null = CLIENTS[0] ?? null,
  extra: { picker?: ComposerPicker; blockedReason?: string } = { picker: PICKER },
): string {
  return renderComposerView({ draft, client, status: IDLE, ...extra })
}

function renderComposer(initialDraft: string, conversationId: string | null): string {
  return renderToStaticMarkup(
    createElement(
      ClientsProvider,
      { initialState: { status: "ready", clients: CLIENTS } },
      createElement(
        ConversationProvider,
        { initialConversationId: conversationId },
        createElement(
          ViewProvider,
          null,
          createElement(NewChatProvider, { initialDraft }, createElement(Composer)),
        ),
      ),
    ),
  )
}

function renderLayout(conversationId: string | null): string {
  return renderToStaticMarkup(
    createElement(
      ViewProvider,
      { initialView: "chat" },
      createElement(AppLayout, { initialConversationId: conversationId }),
    ),
  )
}

describe("submitComposer", () => {
  it("sends the text verbatim through the prompt bridge, clears the input and reports the turn", async () => {
    const { bridge, sent } = fakeBridge(COMPLETED)
    const { effects, calls, statuses } = fakeEffects()

    await submitComposer("  hola  ", bridge, effects)

    expect(sent).toEqual(["  hola  "])
    expect(calls).toEqual(["begin", "clear"])
    expect(statuses).toEqual([SENDING, { kind: "note", text: turnNote(COMPLETED) }])
  })

  it("does nothing for an empty or blank input: nothing is sent and nothing changes", async () => {
    const { bridge, sent } = fakeBridge(COMPLETED)
    const { effects, calls, statuses } = fakeEffects()

    for (const blank of ["", "   ", "\n\t"]) await submitComposer(blank, bridge, effects)
    await submitComposer("", undefined, effects)

    expect(sent).toEqual([])
    expect(calls).toEqual([])
    expect(statuses).toEqual([])
  })

  it("without the bridge appends the message locally and clears the input", async () => {
    const { effects, calls, statuses } = fakeEffects()

    await submitComposer("hola", undefined, effects)

    expect(calls).toEqual(["begin", "local:hola", "clear"])
    expect(statuses).toEqual([IDLE])
  })

  it("keeps the text and says why when the session refuses", async () => {
    const { bridge, sent } = fakeBridge({
      ok: false,
      refusal: { code: "no_session_running", message: "no session is running" },
    })
    const { effects, calls, statuses } = fakeEffects()

    await submitComposer("hola", bridge, effects)

    expect(sent).toEqual(["hola"])
    expect(calls).toEqual(["begin", "clear", "abort", "restore:hola"])
    expect(statuses).toEqual([SENDING, { kind: "refused", text: NO_SESSION_MESSAGE }])
  })

  it("never appends locally when a bridge exists: the live session shows the message", async () => {
    const { bridge } = fakeBridge(COMPLETED)
    const { effects, calls } = fakeEffects()

    await submitComposer("hola", bridge, effects)

    expect(calls.some((call) => call.startsWith("local:"))).toBe(false)
  })

  it("sends the files along with the text and keeps both when the bridge rejects them", async () => {
    const calls: unknown[][] = []
    const bridge: PromptBridge = {
      prompt(...args: unknown[]) {
        calls.push(args)
        return Promise.reject(new Error("unsupported type: a.exe"))
      },
    }
    const { effects, calls: effectCalls, statuses } = fakeEffects()
    const file = { filename: "a.png", mediaType: "image/png", url: "data:image/png;base64,aGk=" }

    await submitComposer("hola", bridge, effects, [file])

    expect(calls).toEqual([["hola", [{ name: "a.png", mimeType: "image/png", data: "aGk=" }]]])
    expect(effectCalls).toEqual(["begin", "clear", "abort", "restore:hola"])
    expect(statuses).toEqual([
      SENDING,
      { kind: "refused", text: "El envío falló: unsupported type: a.exe" },
    ])
  })

  it("makes a distinct thread id per call", () => {
    expect(newThreadId(1)).not.toBe(newThreadId(2))
  })
})

describe("local messages", () => {
  it("withLocalMessage appends a user message to its thread only", () => {
    const one = withLocalMessage({}, "t1", "hola")
    const two = withLocalMessage(one, "t1", "otra")
    const other = withLocalMessage(two, "t2", "x")

    expect(two.t1?.map((message) => message.text)).toEqual(["hola", "otra"])
    expect(new Set(two.t1?.map((message) => message.id)).size).toBe(2)
    expect(two.t1?.[0]).toMatchObject({ kind: "user", attachments: [] })
    expect(other.t2?.map((message) => message.text)).toEqual(["x"])
    expect(one.t1).toHaveLength(1)
  })

  it("renders the appended message in the conversation", () => {
    const local = withLocalMessage({}, "t1", "mensaje nuevo").t1 ?? []

    const html = renderToStaticMarkup(createElement(MessageListView, { messages: local }))

    expect(html).toContain("mensaje nuevo")
  })
})

describe("conversationClient", () => {
  const thread: SessionThreadSummary = {
    id: "new-1",
    title: "Uno",
    status: "completed",
    providerId: "claude",
    instanceId: "claude",
    updatedAt: null,
  }

  it("shows the client the conversation belongs to, not the one picked for the next one", () => {
    expect(conversationClient(undefined, CLIENTS, first)).toBe(first)
    expect(conversationClient({ ...thread, clientId: second.id }, CLIENTS, first)).toBe(second)
    expect(conversationClient(thread, CLIENTS, first)).toBeNull()
  })
})

describe("ComposerView", () => {
  it("shows the draft, the contextual placeholder and the design hint", () => {
    const html = renderView("Ideas para reels")
    expect(html).toContain("Ideas para reels")
    expect(html).toContain(`placeholder="Pide algo para ${first.name}…"`)
    expect(composerPlaceholder(second)).toBe(`Pide algo para ${second.name}…`)
    expect(COMPOSER_HINT).toBe(
      "Enter envía · Shift + Enter salto de línea · @ menciona archivos · / skills y comandos",
    )
    expect(html).toContain(COMPOSER_HINT)
  })

  it("is a form with the message textarea, an attach button and a client switcher", () => {
    const html = renderView("")
    expect(html).toContain("<form")
    expect(html).toContain('name="message"')
    expect(html).toContain('title="Adjuntar"')
    expect(html).toContain('title="Cambiar de cliente"')
    expect(html).toContain(first.name)
    expect(html).toContain("lucide-paperclip")
    expect(html).toContain("lucide-arrow-up")
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u)
  })

  it("can be used without a client", () => {
    const html = renderView("hola", null)
    expect(html).toContain('placeholder="Pide algo…"')
    expect(html).not.toContain('title="Cambiar de cliente"')
    expect(html).not.toMatch(/<button[^>]*title="Enviar"[^>]*disabled/)
  })

  it("keeps attach and the client chip on the left and the model picker next to send on the right", () => {
    const html = renderView("")
    const group = (name: string): string => {
      const start = html.indexOf(`data-slot-name="${name}"`)
      expect(start).toBeGreaterThan(-1)
      const open = html.lastIndexOf("<div", start)
      let depth = 0
      for (const match of html.slice(open).matchAll(/<(\/?)div\b/g)) {
        depth += match[1] === "/" ? -1 : 1
        if (depth === 0) return html.slice(open, open + (match.index ?? 0))
      }
      throw new Error(`unclosed group ${name}`)
    }
    const modelLabel = "Opus 5.5, Alto"

    const left = group("composer-tools")
    expect(left).toContain('title="Adjuntar"')
    expect(left).toContain('title="Cambiar de cliente"')
    expect(left).not.toContain(`aria-label="${modelLabel}"`)
    expect(left).not.toContain('title="Enviar"')

    const right = group("composer-actions")
    expect(right).toMatch(/class="[^"]*\bgap-2\b/)
    expect(right).not.toContain('title="Adjuntar"')
    expect(right).not.toContain('title="Cambiar de cliente"')
    const model = right.indexOf(`aria-label="${modelLabel}"`)
    const send = right.indexOf('title="Enviar"')
    expect(model).toBeGreaterThan(-1)
    expect(send).toBeGreaterThan(model)
    expect(html.indexOf(left)).toBeLessThan(html.indexOf(right))
  })

  it("arms the send button in the accent only when there is text", () => {
    const empty = renderView("")
    const blank = renderView("   ")
    const typed = renderView("hola")
    const sendClasses = (html: string): readonly string[] => {
      const [button = ""] = /<button[^>]*title="Enviar"[^>]*>/.exec(html) ?? []
      return /class="([^"]*)"/.exec(button)?.[1]?.split(" ") ?? []
    }

    for (const html of [empty, blank]) {
      expect(html).toMatch(/<button[^>]*title="Enviar"[^>]*disabled/)
      expect(sendClasses(html)).not.toContain("bg-primary")
    }
    expect(typed).not.toMatch(/<button[^>]*title="Enviar"[^>]*disabled/)
    expect(sendClasses(typed)).toEqual(
      expect.arrayContaining(["bg-primary", "text-primary-foreground"]),
    )
  })

  it("disables the send button while a turn is being sent", () => {
    const html = renderComposerView({ draft: "hola", client: first, status: SENDING })
    expect(html).toMatch(/<button[^>]*title="Enviar"[^>]*disabled/)
  })

  it("shows the note of a finished turn and the sentence of a refusal", () => {
    const render = (status: ComposerStatus) =>
      renderComposerView({ draft: "", client: first, status })

    expect(render({ kind: "note", text: "Turno completado (end_turn) · 5 tokens" })).toContain(
      "Turno completado (end_turn) · 5 tokens",
    )
    expect(render({ kind: "refused", text: NO_SESSION_MESSAGE })).toContain(NO_SESSION_MESSAGE)
    expect(render(IDLE)).not.toContain('data-slot-name="composer-status"')
  })
})

describe("client switcher", () => {
  it("picking a client selects it and starts a new conversation", () => {
    const pickClient = vi.fn()
    const setActiveConversationId = vi.fn()

    composerPickHandler({ pickClient, setActiveConversationId })(second.id)

    expect(pickClient).toHaveBeenCalledExactlyOnceWith(second.id)
    expect(setActiveConversationId).toHaveBeenCalledExactlyOnceWith(null)
  })
})

describe("Composer container", () => {
  it("shows the empty model selector when there is no providers bridge", () => {
    const html = renderComposer("", null)
    expect(html).toContain('data-slot-name="model-picker-trigger"')
    expect(html).toContain("No disponible")
    expect(html).toContain(NO_PROVIDER_MESSAGE)
  })

  it("prefills the input with the draft from the empty state suggestions", () => {
    const html = renderComposer("Plan de contenido de la semana", null)
    expect(html).toContain("Plan de contenido de la semana")
    expect(html).toContain('placeholder="Pide algo…"')
  })
})

describe("composer in the layout", () => {
  it("is pinned at the foot of the chat column in the empty state", () => {
    const html = renderLayout(null)
    const column = html.slice(html.indexOf('data-slot-name="chat-column"'))
    expect(column).toContain('data-slot-name="empty-state"')
    expect(column.indexOf('data-slot-name="composer"')).toBeGreaterThan(
      column.indexOf('data-slot-name="empty-state"'),
    )
  })

  it("is pinned at the foot of the chat column in an active conversation", () => {
    const html = renderLayout("t1")
    const column = html.slice(html.indexOf('data-slot-name="chat-column"'))
    expect(column.indexOf('data-slot-name="composer"')).toBeGreaterThan(
      column.indexOf('data-slot-name="chat-loading"'),
    )
    expect(column).toContain(COMPOSER_HINT)
  })

  it("is not rendered outside the chat view", () => {
    const html = renderToStaticMarkup(
      createElement(ViewProvider, { initialView: "tasks" }, createElement(AppLayout)),
    )
    expect(html).not.toContain('data-slot-name="composer"')
  })
})

describe("composer selection controls", () => {
  it("shows the runtime mode chip only when the mode differs from the default, and no Plan chip", () => {
    const html = renderView("hola")
    expect(html).not.toContain('aria-label="Modo de ejecución:')
    expect(html).not.toMatch(/aria-pressed="[^"]*"[^>]*>(?:<svg.*?<\/svg>)?Plan</)
    const supervised = renderView("hola", first, {
      picker: { ...PICKER, selection: { ...OPUS_HIGH, runtimeMode: "approval-required" } },
    })
    expect(supervised).toContain('aria-label="Modo de ejecución: Supervisado"')
  })

  it("shows a disabled empty model selector when no provider is available", () => {
    const html = renderView("hola", first, {})
    expect(html).toContain('data-slot-name="model-picker-trigger"')
    expect(html).toContain(">No disponible<")
    expect(html).toContain(NO_PROVIDER_MESSAGE)
    const start = html.indexOf('data-slot-name="model-picker-trigger"')
    const button = html.slice(html.lastIndexOf("<button", start), html.indexOf("</button>", start))
    expect(button).toContain("disabled")
    expect(renderView("hola")).not.toContain('data-slot-name="model-picker-trigger"')
  })

  it("disables send with the reason when no provider is ready", () => {
    const html = renderView("hola", first, { blockedReason: NO_PROVIDER_MESSAGE })
    expect(html).toContain(NO_PROVIDER_MESSAGE)
    expect(html).toMatch(/<button[^>]*title="Enviar"[^>]*disabled=""/)
    expect(html).not.toContain("Opus 5.5")
  })

  it("builds the prompt turn from the selection, omitting values the model no longer offers", () => {
    expect(promptTurn(OPUS_HIGH, [CLAUDE])).toEqual(OPUS_HIGH)
    expect(
      promptTurn({ ...OPUS_HIGH, options: [{ id: "effort", value: "turbo" }] }, [CLAUDE]).options,
    ).toEqual([])
  })

  it("forwards the turn to the bridge on submit", async () => {
    const seen: unknown[][] = []
    const bridge: PromptBridge = {
      async prompt(...args: unknown[]) {
        seen.push(args)
        return COMPLETED
      },
    }
    const { effects } = fakeEffects()
    const turn = promptTurn({ ...OPUS_HIGH, interactionMode: "plan" }, [CLAUDE])

    await submitComposer("hola", bridge, effects, [], turn)

    expect(seen).toEqual([
      [
        "hola",
        undefined,
        {
          selection: {
            provider: "claude",
            model: "claude-opus-5-5",
            options: [{ id: "effort", value: "high" }],
          },
          runtimeMode: "full-access",
          interactionMode: "plan",
        },
      ],
    ])
  })
})
