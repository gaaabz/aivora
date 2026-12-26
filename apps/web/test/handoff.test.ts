import type {
  HandoffItem,
  ItemStatus,
  ModelSelection,
  ProviderEvent,
  ProviderStatus,
  TurnItem,
} from "@aivora/contracts"
import { createElement, Fragment } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ComposerView, composerThreadLock } from "../src/chat/composer"
import { IDLE } from "../src/chat/composer-submit"
import {
  resolveHandoffEndpoints,
  resolvePendingHandoff,
  type SnapshotRunState,
} from "../src/chat/handoff-model"
import { type LiveChat, LiveChatContext, useLiveChat } from "../src/chat/live-chat"
import { LISTENING, sourceOf, withFrame } from "../src/chat/live-session"
import { LiveMessagesView } from "../src/chat/messages"
import type { ProviderRow } from "../src/chat/model/rows"
import {
  type ChatSelection,
  instanceLocked,
  type ModelTabId,
  PROVIDER_SWITCH_LOCKED_REASON,
  PROVIDER_SWITCH_WARNING,
  visibleModels,
} from "../src/chat/model-picker"
import { ModelPickerPanel } from "../src/chat/model-picker-view"
import { projectProviderRows } from "../src/chat/provider-rows"
import {
  applyProviderEvent,
  type ProviderRunState,
  type ProviderState,
  reduceProviderEvents,
} from "../src/chat/provider-state"
import { ProviderRowView, ProviderTimeline } from "../src/chat/timeline/provider-timeline"
import type { RespondToRequest } from "../src/chat/use-request-responder"
import { type TurnSource, TurnSourceContext, useTurnSource } from "../src/chat/use-turn-controls"
import { ConversationProvider } from "../src/layout/conversation-context"
import { CLIENTS } from "./clients-fixture"

function provider(overrides: Partial<ProviderStatus> & Pick<ProviderStatus, "id">): ProviderStatus {
  const instanceId = overrides.instanceId ?? overrides.id
  return {
    instanceId,
    continuationKey: overrides.continuationKey ?? `${overrides.id}:home:shared`,
    displayName: overrides.id === "claude" ? "Claude" : overrides.id === "codex" ? "Codex" : "ACP",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: "authenticated",
    models: [],
    supportedRuntimeModes: [],
    reportsContextWindow: true,
    supportsProviderSwitching: true,
    checkedAt: "2026-12-09T00:00:00Z",
    ...overrides,
  }
}

const CLAUDE = provider({
  id: "claude",
  models: [{ slug: "claude-opus-5-5", name: "Claude Opus 5.5", optionDescriptors: [] }],
})
const CLAUDE_WORK = provider({
  id: "claude",
  instanceId: "claude_work",
  displayName: "Claude Work",
  continuationKey: CLAUDE.continuationKey,
  models: [{ slug: "claude-opus-5-5", name: "Claude Opus 5.5", optionDescriptors: [] }],
})
const CODEX = provider({
  id: "codex",
  models: [{ slug: "gpt-6.1-sol", name: "GPT-6.1 Sol", optionDescriptors: [] }],
})
const ACP = provider({
  id: "acp",
  models: [{ slug: "acp-model", name: "ACP Model", optionDescriptors: [] }],
})
const PROVIDERS: readonly ProviderStatus[] = [CLAUDE, CLAUDE_WORK, CODEX, ACP]

const CLAUDE_SEL: ModelSelection = { provider: "claude", model: "claude-opus-5-5", options: [] }
const CODEX_SEL: ModelSelection = { provider: "codex", model: "gpt-6.1-sol", options: [] }

function draft(
  overrides: Partial<ChatSelection> & Pick<ChatSelection, "providerId" | "model">,
): ChatSelection {
  return {
    options: [],
    runtimeMode: "full-access",
    interactionMode: "default",
    ...overrides,
  }
}

const DRAFT_ACP = draft({ providerId: "acp", model: "acp-model" })
const DRAFT_CODEX = draft({ providerId: "codex", model: "gpt-6.1-sol" })

function base(id: string, runId: string, ordinal: number, status: ItemStatus = "completed") {
  return {
    id,
    runId,
    ordinal,
    status,
    startedAt: "2026-12-09T10:00:00Z",
    completedAt: null,
    updatedAt: "2026-12-09T10:00:00Z",
  }
}

function userItem(runId: string, id: string, ordinal: number, next?: ModelSelection): TurnItem {
  return {
    ...base(id, runId, ordinal),
    type: "user_message",
    text: "Hola",
    inputIntent: "turn_start",
    ...(next === undefined ? {} : { modelSwitch: { previous: CLAUDE_SEL, next } }),
  }
}

function assistantItem(runId: string, id: string, ordinal: number): TurnItem {
  return {
    ...base(id, runId, ordinal),
    type: "assistant_message",
    text: "Respuesta",
    streaming: false,
  }
}

function handoffItem(
  runId: string,
  id: string,
  ordinal: number,
  overrides: Partial<HandoffItem> = {},
): HandoffItem {
  return {
    ...base(id, runId, ordinal),
    type: "handoff",
    contextHandoffId: "handoff-1",
    fromProviderIds: ["claude"],
    toProviderId: "codex",
    fromModelSelections: [CLAUDE_SEL],
    toModel: CODEX_SEL,
    strategy: "full_thread_summary",
    summary: "SECRETO nunca visible",
    ...overrides,
  }
}

function runState(id: string, status: ProviderRunState["status"]): ProviderRunState {
  return { id, status, startedAt: "2026-12-09T10:00:00Z", endedAt: null }
}

function pendingFor(
  items: readonly TurnItem[],
  runs: Readonly<Record<string, ProviderRunState>>,
  draftSelection: ChatSelection,
  providers: readonly ProviderStatus[] = PROVIDERS,
) {
  return resolvePendingHandoff({
    items,
    runs,
    runOrder: Object.keys(runs),
    draft: draftSelection,
    providers,
  })
}

describe("resolvePendingHandoff", () => {
  it("is null in an empty thread", () => {
    expect(pendingFor([], {}, DRAFT_CODEX)).toBeNull()
  })

  it("appears when the draft destination differs by continuation key, with deduped origins", () => {
    const items: TurnItem[] = [
      userItem("run-1", "u1", 1),
      assistantItem("run-1", "a1", 2),
      handoffItem("run-2", "h2", 3),
      userItem("run-2", "u2", 4),
      assistantItem("run-2", "a2", 5),
      userItem("run-3", "u3", 6, CODEX_SEL),
      assistantItem("run-3", "a3", 7),
    ]
    const runs = {
      "run-1": runState("run-1", "completed"),
      "run-2": runState("run-2", "completed"),
      "run-3": runState("run-3", "completed"),
    }
    const pending = pendingFor(items, runs, DRAFT_ACP)
    expect(pending?.from.map((endpoint) => endpoint.label)).toEqual([
      "Claude Opus 5.5",
      "GPT-6.1 Sol",
    ])
    expect(pending?.to.label).toBe("ACP Model")
  })

  it("disappears when the draft returns to the last run's destination", () => {
    const items: TurnItem[] = [
      handoffItem("run-2", "h2", 1),
      userItem("run-2", "u2", 2),
      assistantItem("run-2", "a2", 3),
    ]
    const runs = { "run-2": runState("run-2", "completed") }
    expect(pendingFor(items, runs, DRAFT_CODEX)).toBeNull()
    expect(pendingFor(items, runs, DRAFT_ACP)?.from.map((e) => e.label)).toEqual([
      "Claude Opus 5.5",
      "GPT-6.1 Sol",
    ])
  })

  it("is not a handoff between instances of the same driver sharing the continuation key", () => {
    const items: TurnItem[] = [
      userItem("run-1", "u1", 1, CLAUDE_SEL),
      assistantItem("run-1", "a1", 2),
    ]
    const runs = { "run-1": runState("run-1", "completed") }
    const sameHome = draft({
      providerId: "claude",
      instanceId: "claude_work",
      continuationKey: CLAUDE.continuationKey,
      model: "claude-opus-5-5",
    })
    expect(pendingFor(items, runs, sameHome)).toBeNull()
    expect(pendingFor(items, runs, DRAFT_CODEX)?.from[0]?.label).toBe("Claude Opus 5.5")
  })

  it("hides while the handoff run is starting so it does not duplicate the confirmed row", () => {
    const items: TurnItem[] = [
      userItem("run-1", "u1", 1),
      assistantItem("run-1", "a1", 2),
      handoffItem("run-2", "h2", 3, { status: "running" }),
      userItem("run-2", "u2", 4),
    ]
    const runs = {
      "run-1": runState("run-1", "completed"),
      "run-2": runState("run-2", "starting"),
    }
    expect(pendingFor(items, runs, DRAFT_ACP)).toBeNull()
  })

  it("is null when the destination provider is not usable", () => {
    const off = provider({ ...CODEX, installed: false, status: "error", models: [] })
    const items: TurnItem[] = [
      userItem("run-1", "u1", 1, CLAUDE_SEL),
      assistantItem("run-1", "a1", 2),
    ]
    const runs = { "run-1": runState("run-1", "completed") }
    expect(pendingFor(items, runs, DRAFT_CODEX, [CLAUDE, off])).toBeNull()
  })
})

describe("resolveHandoffEndpoints", () => {
  it("falls back to provider ids and to the run selection when the item lacks selections", () => {
    const skeleton = handoffItem("run-2", "h2", 1, {
      fromProviderIds: ["claude", "codex", "claude"],
      toProviderId: "codex",
      fromModelSelections: undefined,
      toModel: undefined,
      summary: undefined,
    })
    const withoutRun = resolveHandoffEndpoints(skeleton, PROVIDERS)
    expect(withoutRun.from.map((endpoint) => endpoint.label)).toEqual(["Claude", "Codex"])
    expect(withoutRun.to.label).toBe("Codex")
    const withRun = resolveHandoffEndpoints(skeleton, PROVIDERS, CODEX_SEL)
    expect(withRun.to.label).toBe("GPT-6.1 Sol")
  })

  it("labels unknown slugs and dedupes repeated source selections", () => {
    const item = handoffItem("run-2", "h2", 1, {
      fromModelSelections: [CLAUDE_SEL, CLAUDE_SEL],
      toModel: { provider: "codex", model: "gpt-futuro", options: [] },
    })
    const resolved = resolveHandoffEndpoints(item, PROVIDERS)
    expect(resolved.from.map((endpoint) => endpoint.label)).toEqual(["Claude Opus 5.5"])
    expect(resolved.to.label).toBe("gpt-futuro")
  })
})

function numbered(events: readonly ProviderEvent[]): readonly ProviderEvent[] {
  return events.map((event, index) => ({ ...event, seq: index + 1 }))
}

function handoffEvents(
  status: ItemStatus,
  runStatus: ProviderRunState["status"],
): readonly ProviderEvent[] {
  return numbered([
    {
      seq: 0,
      type: "run.updated",
      run: { id: "run-2", status: "starting", updatedAt: "2026-12-09T10:00:00Z" },
    },
    { seq: 0, type: "item.upserted", item: handoffItem("run-2", "h2", 1, { status }) },
    { seq: 0, type: "item.upserted", item: userItem("run-2", "u2", 2) },
    { seq: 0, type: "item.upserted", item: assistantItem("run-2", "a2", 3) },
    {
      seq: 0,
      type: "run.updated",
      run: { id: "run-2", status: runStatus, updatedAt: "2026-12-09T10:01:00Z" },
    },
  ])
}

function renderTimeline(events: readonly ProviderEvent[]): string {
  const rows = projectProviderRows(reduceProviderEvents(events), PROVIDERS)
  return renderToStaticMarkup(createElement(ProviderTimeline, { rows }))
}

describe("confirmed handoff row", () => {
  it("renders before the user message with origin and destination models and never the summary", () => {
    const rows = projectProviderRows(
      reduceProviderEvents(handoffEvents("completed", "completed")),
      PROVIDERS,
    )
    const kinds = rows.map((row) => row.kind)
    expect(kinds.indexOf("provider-handoff")).toBeLessThan(kinds.indexOf("provider-user"))
    const html = renderTimeline(handoffEvents("completed", "completed"))
    expect(html).toContain('data-slot-name="handoff-row"')
    expect(html).toContain("Traspaso de contexto")
    expect(html).not.toContain("Traspaso de contexto pendiente")
    expect(html).toContain("Claude Opus 5.5")
    expect(html).toContain("GPT-6.1 Sol")
    expect(html).not.toContain("SECRETO")
    expect(html).not.toContain("data-danger")
  })

  it("paints the danger tone when the item failed and keeps the row when the run was interrupted", () => {
    const failed = renderTimeline(handoffEvents("failed", "failed"))
    expect(failed).toContain('data-danger="true"')
    expect(failed).toContain("text-danger")
    const interrupted = renderTimeline(handoffEvents("interrupted", "interrupted"))
    expect(interrupted).toContain('data-slot-name="handoff-row"')
    expect(interrupted).toContain("Traspaso de contexto")
  })
})

describe("unknown item tolerance", () => {
  it("ignores item types it does not know without throwing", () => {
    const weird = { ...userItem("run-1", "u1", 1), type: "future_item" } as unknown as TurnItem
    const state: ProviderState = {
      items: [weird],
      runs: { "run-1": runState("run-1", "completed") },
      runOrder: ["run-1"],
      lastSeq: 0,
      requests: {},
      usage: null,
      limits: [],
      provider: null,
    }
    expect(() => projectProviderRows(state, PROVIDERS)).not.toThrow()
    expect(projectProviderRows(state, PROVIDERS)).toEqual([])
  })

  it("renders nothing for a row kind it does not know", () => {
    const row = { kind: "provider-future", id: "x" } as unknown as ProviderRow
    const html = renderToStaticMarkup(createElement(ProviderRowView, { row }))
    expect(html).toBe("")
  })
})

describe("composer thread lock wiring", () => {
  const claudeThreadState: ProviderState = {
    items: [userItem("run-1", "u1", 1, CLAUDE_SEL), assistantItem("run-1", "a1", 2)],
    runs: { "run-1": runState("run-1", "completed") },
    runOrder: ["run-1"],
    lastSeq: 2,
    requests: {},
    usage: null,
    limits: [],
    provider: null,
  }
  const draftClaude = draft({ providerId: "claude", model: "claude-opus-5-5" })

  it("without a live session, keeps the last run's provider reachable and never locks by unknown capability", () => {
    const lock = composerThreadLock({
      state: claudeThreadState,
      live: false,
      selection: draftClaude,
      providers: PROVIDERS,
    })
    expect(lock).toMatchObject({
      providerId: "claude",
      instanceId: "claude",
      continuationKey: CLAUDE.continuationKey,
      switchAllowed: undefined,
    })
    expect(instanceLocked(lock, CLAUDE)).toBe(false)
    expect(instanceLocked(lock, CLAUDE_WORK)).toBe(false)
    expect(instanceLocked(lock, CODEX)).toBe(false)
    const models = visibleModels(PROVIDERS, "codex", "", lock, new Set())
    expect(models.length).toBeGreaterThan(0)
    expect(models.every((model) => model.lockedReason === undefined)).toBe(true)
  })

  it("with an explicitly declared false capability, locks other providers with the exact texts", () => {
    const noSwitch = [provider({ ...CLAUDE, supportsProviderSwitching: false }), CODEX, ACP]
    const lock = composerThreadLock({
      state: claudeThreadState,
      live: true,
      selection: draftClaude,
      providers: noSwitch,
    })
    expect(lock).toMatchObject({
      providerId: "claude",
      instanceId: "claude",
      switchAllowed: false,
    })
    expect(instanceLocked(lock, CLAUDE)).toBe(false)
    expect(instanceLocked(lock, CODEX)).toBe(true)
    const models = visibleModels(noSwitch, "codex", "", lock, new Set())
    expect(models.length).toBeGreaterThan(0)
    expect(models.every((model) => model.lockedReason === PROVIDER_SWITCH_LOCKED_REASON)).toBe(true)
    expect(PROVIDER_SWITCH_WARNING).toEqual({
      title: "Empieza un chat nuevo para cambiar de proveedor",
      description: "Este hilo no admite cambiar de proveedor una vez iniciado.",
    })
  })

  it("with the catalog still loading, capability stays unknown and nothing locks", () => {
    const lock = composerThreadLock({
      state: claudeThreadState,
      live: true,
      selection: draftClaude,
      providers: [],
    })
    expect(lock?.switchAllowed).toBeUndefined()
    expect(instanceLocked(lock, CODEX)).toBe(false)
  })

  it("without real items there is no lock even when a thread id exists", () => {
    const empty: ProviderState = { ...claudeThreadState, items: [], runs: {}, runOrder: [] }
    expect(
      composerThreadLock({
        state: empty,
        live: false,
        selection: draftClaude,
        providers: PROVIDERS,
      }),
    ).toBeNull()
  })

  it("with a live session declaring switching, every provider stays reachable", () => {
    const liveState: ProviderState = { ...claudeThreadState, provider: CLAUDE }
    const lock = composerThreadLock({
      state: liveState,
      live: true,
      selection: draftClaude,
      providers: PROVIDERS,
    })
    expect(lock?.switchAllowed).toBe(true)
    expect(instanceLocked(lock, CODEX)).toBe(false)
    expect(instanceLocked(lock, ACP)).toBe(false)
  })
})

describe("pending handoff row rendering", () => {
  const respond: RespondToRequest = async () => ({ ok: false, error: "request_not_live" })

  function claudeEvents(): readonly ProviderEvent[] {
    return numbered([
      {
        seq: 0,
        type: "run.updated",
        run: { id: "run-1", status: "running", updatedAt: "2026-12-09T10:00:00Z" },
      },
      { seq: 0, type: "item.upserted", item: userItem("run-1", "u1", 1, CLAUDE_SEL) },
      { seq: 0, type: "item.upserted", item: assistantItem("run-1", "a1", 2) },
      {
        seq: 0,
        type: "run.updated",
        run: { id: "run-1", status: "completed", updatedAt: "2026-12-09T10:01:00Z" },
      },
    ])
  }

  it("mounts the pending row at the foot of the live timeline", () => {
    const state = reduceProviderEvents(claudeEvents())
    const pending = resolvePendingHandoff({
      items: state.items,
      runs: state.runs,
      runOrder: state.runOrder,
      draft: DRAFT_ACP,
      providers: PROVIDERS,
    })
    expect(pending?.from.map((endpoint) => endpoint.label)).toEqual(["Claude Opus 5.5"])
    const html = renderToStaticMarkup(
      createElement(LiveMessagesView, {
        rows: projectProviderRows(state, PROVIDERS),
        respond,
        pending,
      }),
    )
    expect(html).toContain("Traspaso de contexto pendiente")
    expect(html).toContain("Claude Opus 5.5")
    expect(html).toContain("ACP Model")
    expect(html).toContain("→")
  })

  it("mounts the pending row for another provider destination with persisted run evidence", () => {
    const state = reduceProviderEvents(claudeEvents())
    const pending = resolvePendingHandoff({
      items: state.items,
      runs: state.runs,
      runOrder: state.runOrder,
      draft: DRAFT_CODEX,
      providers: PROVIDERS,
    })
    const html = renderToStaticMarkup(
      createElement(LiveMessagesView, {
        rows: projectProviderRows(state, PROVIDERS),
        respond,
        pending,
      }),
    )
    expect(html).toContain("Traspaso de contexto pendiente")
    expect(html).toContain("Claude Opus 5.5")
    expect(html).toContain("GPT-6.1 Sol")
  })

  it("does not mount the pending row when the draft is back on the last run's provider", () => {
    const state = reduceProviderEvents(claudeEvents())
    const pending = resolvePendingHandoff({
      items: state.items,
      runs: state.runs,
      runOrder: state.runOrder,
      draft: draft({ providerId: "claude", model: "claude-opus-5-5" }),
      providers: PROVIDERS,
    })
    expect(pending).toBeNull()
    const html = renderToStaticMarkup(
      createElement(LiveMessagesView, {
        rows: projectProviderRows(state, PROVIDERS),
        respond,
        pending,
      }),
    )
    expect(html).not.toContain("Traspaso de contexto pendiente")
  })
})

const PROBE_SELECTION = draft({ providerId: "claude", model: "claude-opus-5-5" })

function LockProbe({
  tab,
  providers,
}: {
  readonly tab: ModelTabId
  readonly providers: readonly ProviderStatus[]
}) {
  const chat = useLiveChat()
  const turn = useTurnSource()
  const lock = composerThreadLock({
    state: chat.provider,
    live: turn !== null,
    selection: PROBE_SELECTION,
    providers,
  })
  const client = CLIENTS[0]
  if (client === undefined) throw new Error("fixture needs a client")
  return createElement(
    Fragment,
    null,
    createElement(ComposerView, {
      draft: "",
      client,
      clients: CLIENTS,
      status: IDLE,
      onDraft: () => undefined,
      onSubmit: async () => true,
      onPickClient: () => undefined,
      picker: {
        providers,
        selection: PROBE_SELECTION,
        lock,
        onChange: () => undefined,
      },
    }),
    createElement(ModelPickerPanel, {
      providers,
      selection: PROBE_SELECTION,
      lock,
      tab,
      query: "",
      onTab: () => undefined,
      onQuery: () => undefined,
      onModel: () => undefined,
      onOption: () => undefined,
    }),
  )
}

describe("composer lock mounted through useLiveChat snapshot state", () => {
  const respondStub: RespondToRequest = async () => ({ ok: false, error: "request_not_live" })

  function renderProbe(
    tab: ModelTabId,
    options: {
      readonly live?: boolean
      readonly providers?: readonly ProviderStatus[]
    } = {},
  ): string {
    const runs: Readonly<Record<string, SnapshotRunState>> = {
      "run-1": {
        id: "run-1",
        status: "completed",
        startedAt: null,
        endedAt: null,
        providerId: "claude",
        instanceId: "claude",
      },
    }
    const snapshotState: ProviderState = {
      items: [userItem("run-1", "u1", 1), assistantItem("run-1", "a1", 2)],
      runs: runs as ProviderState["runs"],
      runOrder: ["run-1"],
      lastSeq: 2,
      requests: {},
      usage: null,
      limits: [],
      provider: null,
    }
    const listening = withFrame(LISTENING, { type: "provider-snapshot", state: snapshotState })
    const chatValue: LiveChat = {
      source: sourceOf(listening),
      asking: false,
      provider: listening.provider,
      respond: respondStub,
    }
    const turnValue: TurnSource = {
      control: {
        prompt: async () => ({ ok: true }),
        interrupt: async () => ({ ok: true }),
        forceStop: async () => ({ ok: true }),
        promote: async () => ({ ok: true }),
        edit: async () => ({ ok: true }),
        cancel: async () => ({ ok: true }),
        resume: async () => ({ ok: true }),
      },
      snapshot: {
        state: snapshotState,
        activeRunId: null,
        supportsSteer: false,
        queue: [],
        queueHeld: false,
      },
    }
    const probe = createElement(LockProbe, {
      tab,
      providers: options.providers ?? PROVIDERS,
    })
    return renderToStaticMarkup(
      createElement(
        LiveChatContext.Provider,
        { value: chatValue },
        createElement(
          ConversationProvider,
          null,
          options.live === true
            ? createElement(TurnSourceContext.Provider, { value: turnValue }, probe)
            : probe,
        ),
      ),
    )
  }

  it("without a live session, capability stays unknown and nothing locks with the no-switch warning", () => {
    expect(PROVIDER_SWITCH_WARNING).toEqual({
      title: "Empieza un chat nuevo para cambiar de proveedor",
      description: "Este hilo no admite cambiar de proveedor una vez iniciado.",
    })
    const codexTab = renderProbe("codex")
    expect(codexTab).toContain("GPT-6.1 Sol")
    expect(codexTab).not.toContain('aria-disabled="true"')
    expect(codexTab).not.toContain(PROVIDER_SWITCH_LOCKED_REASON)
    const claudeTab = renderProbe("claude")
    expect(claudeTab).toContain("Claude Opus 5.5")
    expect(claudeTab).not.toContain('aria-disabled="true"')
  })

  it("with a live session and explicitly false capability, other providers lock with the exact reason", () => {
    const noSwitch = [provider({ ...CLAUDE, supportsProviderSwitching: false }), CODEX, ACP]
    const codexTab = renderProbe("codex", { live: true, providers: noSwitch })
    expect(codexTab).toContain("GPT-6.1 Sol")
    expect(codexTab).toContain(PROVIDER_SWITCH_LOCKED_REASON)
    const claudeTab = renderProbe("claude", { live: true, providers: noSwitch })
    expect(claudeTab).toContain("Claude Opus 5.5")
    expect(claudeTab).not.toContain('aria-disabled="true"')
  })
})

describe("composer lock without a run origin", () => {
  it("returns no lock instead of deriving an origin from the draft", () => {
    const state: ProviderState = {
      items: [userItem("run-1", "u1", 1), assistantItem("run-1", "a1", 2)],
      runs: { "run-1": runState("run-1", "completed") },
      runOrder: ["run-1"],
      lastSeq: 2,
      requests: {},
      usage: null,
      limits: [],
      provider: null,
    }
    expect(
      composerThreadLock({
        state,
        live: false,
        selection: draft({ providerId: "claude", model: "claude-opus-5-5" }),
        providers: PROVIDERS,
      }),
    ).toBeNull()
  })
})

describe("plain runs in the snapshot", () => {
  it("shows the pending row from the run provider fields when the snapshot carries them", () => {
    const items: TurnItem[] = [userItem("run-1", "u1", 1), assistantItem("run-1", "a1", 2)]
    const runs: Readonly<Record<string, SnapshotRunState>> = {
      "run-1": { ...runState("run-1", "completed"), providerId: "claude", instanceId: "claude" },
    }
    const pending = resolvePendingHandoff({
      items,
      runs,
      runOrder: ["run-1"],
      draft: DRAFT_CODEX,
      providers: PROVIDERS,
    })
    expect(pending?.from.map((endpoint) => endpoint.label)).toEqual(["Claude"])
    expect(pending?.to.label).toBe("GPT-6.1 Sol")
    expect(
      resolvePendingHandoff({
        items,
        runs,
        runOrder: ["run-1"],
        draft: draft({ providerId: "claude", model: "claude-opus-5-5" }),
        providers: PROVIDERS,
      }),
    ).toBeNull()
  })

  it("shows no pending row for a legacy snapshot whose runs carry no provider", () => {
    const items: TurnItem[] = [userItem("run-1", "u1", 1), assistantItem("run-1", "a1", 2)]
    const runs = { "run-1": runState("run-1", "completed") }
    expect(
      resolvePendingHandoff({
        items,
        runs,
        runOrder: ["run-1"],
        draft: DRAFT_CODEX,
        providers: PROVIDERS,
      }),
    ).toBeNull()
  })

  it("does not alter the lock origin when the draft changes", () => {
    const state: ProviderState = {
      items: [userItem("run-1", "u1", 1), assistantItem("run-1", "a1", 2)],
      runs: {
        "run-1": {
          ...runState("run-1", "completed"),
          providerId: "claude",
          instanceId: "claude",
        } as SnapshotRunState,
      } as ProviderState["runs"],
      runOrder: ["run-1"],
      lastSeq: 2,
      requests: {},
      usage: null,
      limits: [],
      provider: null,
    }
    const withClaudeDraft = composerThreadLock({
      state,
      live: false,
      selection: draft({ providerId: "claude", model: "claude-opus-5-5" }),
      providers: PROVIDERS,
    })
    const withCodexDraft = composerThreadLock({
      state,
      live: false,
      selection: DRAFT_CODEX,
      providers: PROVIDERS,
    })
    expect(withClaudeDraft).toMatchObject({
      providerId: "claude",
      instanceId: "claude",
      continuationKey: CLAUDE.continuationKey,
    })
    expect(withCodexDraft).toMatchObject({
      providerId: withClaudeDraft?.providerId,
      instanceId: withClaudeDraft?.instanceId,
      continuationKey: withClaudeDraft?.continuationKey,
      switchAllowed: undefined,
    })
  })
})

describe("live run updates after a snapshot", () => {
  it("takes the origin from the newest started run, not the previous one", () => {
    const state = reduceProviderEvents([
      {
        seq: 1,
        type: "run.updated",
        run: {
          id: "run-a",
          status: "completed",
          updatedAt: "2026-12-09T10:00:00.000Z",
          providerId: "claude",
          instanceId: "claude",
        },
      },
      { seq: 2, type: "item.upserted", item: userItem("run-a", "u1", 1) },
      {
        seq: 3,
        type: "run.updated",
        run: {
          id: "run-b",
          status: "running",
          updatedAt: "2026-12-09T10:01:00.000Z",
          providerId: "codex",
          instanceId: "codex",
        },
      },
      { seq: 4, type: "item.upserted", item: userItem("run-b", "u2", 2) },
    ])
    const lock = composerThreadLock({
      state,
      live: true,
      selection: DRAFT_CODEX,
      providers: PROVIDERS,
    })
    expect(lock).toMatchObject({
      providerId: "codex",
      instanceId: "codex",
      continuationKey: CODEX.continuationKey,
      switchAllowed: true,
    })
    const pending = resolvePendingHandoff({
      items: state.items,
      runs: state.runs,
      runOrder: state.runOrder,
      draft: DRAFT_ACP,
      providers: PROVIDERS,
    })
    expect(pending?.from.map((endpoint) => endpoint.label)).toEqual(["Codex"])
    expect(pending?.to.label).toBe("ACP Model")
    expect(
      resolvePendingHandoff({
        items: state.items,
        runs: state.runs,
        runOrder: state.runOrder,
        draft: DRAFT_CODEX,
        providers: PROVIDERS,
      }),
    ).toBeNull()
  })
})

describe("snapshot frame followed by live run updates", () => {
  it("takes the origin from the live run B, not the snapshot run A", () => {
    const snapshotState: ProviderState = {
      items: [userItem("run-a", "u1", 1), assistantItem("run-a", "a1", 2)],
      runs: {
        "run-a": {
          id: "run-a",
          status: "completed",
          startedAt: null,
          endedAt: null,
          providerId: "claude",
          instanceId: "claude",
        } as SnapshotRunState,
      } as ProviderState["runs"],
      runOrder: ["run-a"],
      lastSeq: 2,
      requests: {},
      usage: null,
      limits: [],
      provider: null,
    }
    let state = withFrame(LISTENING, {
      type: "provider-snapshot",
      state: snapshotState,
    }).provider
    state = applyProviderEvent(state, {
      seq: 3,
      type: "run.updated",
      run: {
        id: "run-b",
        status: "running",
        updatedAt: "2026-12-09T10:01:00.000Z",
        providerId: "codex",
        instanceId: "codex",
      },
    })
    state = applyProviderEvent(state, {
      seq: 4,
      type: "item.upserted",
      item: userItem("run-b", "u2", 3),
    })
    state = applyProviderEvent(state, {
      seq: 5,
      type: "run.updated",
      run: { id: "run-b", status: "completed", updatedAt: "2026-12-09T10:02:00.000Z" },
    })
    expect(state.runs["run-b"]).toMatchObject({ providerId: "codex", instanceId: "codex" })
    const lock = composerThreadLock({
      state,
      live: true,
      selection: DRAFT_CODEX,
      providers: PROVIDERS,
    })
    expect(lock).toMatchObject({
      providerId: "codex",
      instanceId: "codex",
      continuationKey: CODEX.continuationKey,
      switchAllowed: true,
    })
    const pending = resolvePendingHandoff({
      items: state.items,
      runs: state.runs,
      runOrder: state.runOrder,
      draft: DRAFT_ACP,
      providers: PROVIDERS,
    })
    expect(pending?.from.map((endpoint) => endpoint.label)).toEqual(["Codex"])
    expect(pending?.to.label).toBe("ACP Model")
    expect(
      resolvePendingHandoff({
        items: state.items,
        runs: state.runs,
        runOrder: state.runOrder,
        draft: DRAFT_CODEX,
        providers: PROVIDERS,
      }),
    ).toBeNull()
  })

  it("leaves the origin unknown when the latest started run carries no provider, even with a session provider", () => {
    const state: ProviderState = {
      items: [userItem("run-a", "u1", 1), assistantItem("run-a", "a1", 2)],
      runs: { "run-a": runState("run-a", "completed") },
      runOrder: ["run-a"],
      lastSeq: 2,
      requests: {},
      usage: null,
      limits: [],
      provider: CLAUDE,
    }
    expect(
      composerThreadLock({
        state,
        live: true,
        selection: draft({ providerId: "claude", model: "claude-opus-5-5" }),
        providers: PROVIDERS,
      }),
    ).toBeNull()
    expect(
      resolvePendingHandoff({
        items: state.items,
        runs: state.runs,
        runOrder: state.runOrder,
        draft: DRAFT_CODEX,
        providers: PROVIDERS,
      }),
    ).toBeNull()
  })
})
