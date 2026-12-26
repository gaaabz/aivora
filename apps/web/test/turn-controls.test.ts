import type {
  ErrorItem,
  ProviderStatus,
  RunInterruptRequestItem,
  RunInterruptResultItem,
  TurnItem,
} from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { type ComposerTurnProps, ComposerView } from "../src/chat/composer"
import { IDLE } from "../src/chat/composer-submit"
import { contextMeterOf, meterTone } from "../src/chat/context-meter"
import { resolveComposerDispatchMode, submitLabel, submitTooltip } from "../src/chat/dispatch-mode"
import {
  ErrorBannerView,
  errorText,
  formatResetTime,
  latestRunError,
  rejectsModel,
} from "../src/chat/error-banner"
import { providerBannerOf } from "../src/chat/provider-banner-model"
import { EMPTY_PROVIDER_STATE, type ProviderState } from "../src/chat/provider-state"
import { QueueControlView } from "../src/chat/queue-control"
import { RunStopNoticeView, stopNoticeOf } from "../src/chat/run-stop-notice"
import { stopButtonCopy } from "../src/chat/stop-button"
import { limitLine } from "../src/chat/usage-limits"
import {
  beginQueueEdit,
  type ControlResult,
  cancelQueueEdit,
  createTurnActions,
  type QueuedRun,
} from "../src/chat/use-turn-controls"
import { ConversationProvider } from "../src/layout/conversation-context"
import { CLIENTS } from "./clients-fixture"

const OK: ControlResult = { ok: true }

function fakeControl() {
  return {
    prompt: vi.fn(async () => OK),
    interrupt: vi.fn(async () => OK),
    forceStop: vi.fn(async () => OK),
    promote: vi.fn(async () => OK),
    edit: vi.fn(async () => OK),
    cancel: vi.fn(async () => OK),
    resume: vi.fn(async () => OK),
  }
}

const BASE = {
  ordinal: 1,
  status: "running" as const,
  startedAt: "2026-01-01T00:00:00.000Z",
  completedAt: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
}

function stateWith(items: readonly TurnItem[]): ProviderState {
  return {
    ...EMPTY_PROVIDER_STATE,
    items,
    runs: { r1: { id: "r1", status: "running", startedAt: BASE.startedAt, endedAt: null } },
    runOrder: ["r1"],
  }
}

function provider(overrides: Partial<ProviderStatus> = {}): ProviderStatus {
  return {
    instanceId: overrides.instanceId ?? overrides.id ?? "claude",
    continuationKey:
      overrides.continuationKey ??
      `${overrides.id ?? "claude"}:instance:${overrides.instanceId ?? overrides.id ?? "claude"}`,
    id: "claude",
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: "2.1.0",
    status: "ready",
    auth: "authenticated",
    models: [],
    supportedRuntimeModes: [],
    reportsContextWindow: true,
    checkedAt: BASE.updatedAt,
    ...overrides,
  }
}

describe("dispatch table", () => {
  it("sends without a turn, queues without steer, steers with steer and the modifier flips", () => {
    expect(resolveComposerDispatchMode({ running: false, supportsSteer: true })).toBe("send")
    expect(
      resolveComposerDispatchMode({ running: false, supportsSteer: false, modifier: true }),
    ).toBe("send")
    expect(resolveComposerDispatchMode({ running: true, supportsSteer: false })).toBe("queue")
    expect(
      resolveComposerDispatchMode({ running: true, supportsSteer: false, modifier: true }),
    ).toBe("queue")
    expect(resolveComposerDispatchMode({ running: true, supportsSteer: true })).toBe("steer")
    expect(
      resolveComposerDispatchMode({ running: true, supportsSteer: true, modifier: true }),
    ).toBe("queue")
  })

  it("defaults to queue with followUpBehavior=queue and the modifier steers", () => {
    const base = { running: true, supportsSteer: true, followUpBehavior: "queue" } as const
    expect(resolveComposerDispatchMode(base)).toBe("queue")
    expect(resolveComposerDispatchMode({ ...base, modifier: true })).toBe("steer")
  })

  it("labels the submit button by priority", () => {
    const idle = { running: false, editingQueued: false, queueHeld: false, draftEmpty: false }
    expect(submitLabel({ ...idle, mode: "send" })).toBe("Enviar mensaje")
    expect(submitLabel({ ...idle, running: true, mode: "steer" })).toBe("Dirigir mensaje")
    expect(submitLabel({ ...idle, running: true, mode: "queue" })).toBe("Encolar mensaje")
    expect(submitLabel({ ...idle, running: true, mode: "steer", editingQueued: true })).toBe(
      "Actualizar mensaje en cola",
    )
    expect(submitLabel({ ...idle, mode: "send", queueHeld: true, draftEmpty: true })).toBe(
      "Reanudar hilo",
    )
  })

  it("explains the click and modifier-click while a turn runs", () => {
    const base = {
      label: "Dirigir mensaje",
      running: true,
      supportsSteer: true,
      modifierLabel: "Ctrl",
    }
    expect(submitTooltip(base)).toBe("Clic para dirigir, Ctrl-clic para encolar")
    expect(submitTooltip({ ...base, followUpBehavior: "queue", modifierLabel: "⌘" })).toBe(
      "Clic para encolar, ⌘-clic para dirigir",
    )
    expect(submitTooltip({ ...base, shortcut: "Alt+Enter" })).toBe(
      "Clic para dirigir, Ctrl-clic o Alt+Enter para encolar",
    )
    expect(submitTooltip({ ...base, running: false, label: "Enviar mensaje" })).toBe(
      "Enviar mensaje",
    )
  })
})

function renderComposer(draft: string, turn: Partial<ComposerTurnProps>): string {
  const first = CLIENTS[0]
  if (first === undefined) throw new Error("no client")
  return renderToStaticMarkup(
    createElement(
      ConversationProvider,
      null,
      createElement(ComposerView, {
        draft,
        client: first,
        clients: CLIENTS,
        status: IDLE,
        onDraft: () => undefined,
        onSubmit: async () => true,
        onPickClient: () => undefined,
        platform: "Win32",
        turn: {
          running: false,
          supportsSteer: true,
          queueHeld: false,
          editingQueued: false,
          saving: false,
          stopPhase: "idle",
          onStop: () => undefined,
          onResume: () => undefined,
          ...turn,
        },
      }),
    ),
  )
}

describe("composer primary action", () => {
  it("shows the stop button while a turn runs and the draft is empty", () => {
    const html = renderComposer("", { running: true })
    expect(html).toContain('aria-label="Detener generación"')
    expect(html).toContain('title="Interrumpir"')
  })

  it("offers to stop background work of an idle session, also with a draft", () => {
    for (const draft of ["", "hola"]) {
      const html = renderComposer(draft, { backgroundWork: true })
      expect(html).toContain('aria-label="Detener trabajo en segundo plano"')
      expect(html).toContain('aria-label="Enviar mensaje"')
    }
    expect(renderComposer("hola", {})).not.toContain("composer-stop")
    expect(renderComposer("", { running: true, backgroundWork: true })).toContain(
      'aria-label="Detener generación"',
    )
  })

  it("names the submit button after the dispatch mode", () => {
    expect(renderComposer("hola", { running: true })).toContain('aria-label="Dirigir mensaje"')
    expect(renderComposer("hola", { running: true, supportsSteer: false })).toContain(
      'aria-label="Encolar mensaje"',
    )
    expect(renderComposer("hola", { running: true, editingQueued: true })).toContain(
      'aria-label="Actualizar mensaje en cola"',
    )
    expect(renderComposer("", { queueHeld: true })).toContain('aria-label="Reanudar hilo"')
    expect(renderComposer("hola", {})).toContain('aria-label="Enviar mensaje"')
  })
})

describe("stop phases", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("interrupts once, re-enables after 10 s and guards clicks for 500 ms after landing", async () => {
    const control = fakeControl()
    const { stopper } = createTurnActions(control)
    expect(stopper.stop()).toBe(true)
    expect(stopper.stop()).toBe(false)
    expect(control.interrupt).toHaveBeenCalledTimes(1)
    expect(stopper.getState()).toBe("pending")
    expect(stopButtonCopy("pending")).toEqual({
      ariaLabel: "Deteniendo",
      tooltip: "Deteniendo…",
      disabled: true,
    })

    await vi.advanceTimersByTimeAsync(9_999)
    expect(stopper.getState()).toBe("pending")
    await vi.advanceTimersByTimeAsync(1)
    expect(stopper.getState()).toBe("timedOut")
    expect(stopButtonCopy("timedOut").disabled).toBe(false)

    expect(stopper.stop()).toBe(true)
    expect(control.interrupt).toHaveBeenCalledTimes(2)

    stopper.runEnded()
    expect(stopper.getState()).toBe("landed")
    expect(stopper.stop()).toBe(false)
    expect(control.interrupt).toHaveBeenCalledTimes(2)
    expect(renderComposer("hola", { stopPhase: "landed" })).toContain('data-guard="true"')
    await vi.advanceTimersByTimeAsync(499)
    expect(stopper.getState()).toBe("landed")
    await vi.advanceTimersByTimeAsync(1)
    expect(stopper.getState()).toBe("idle")
  })
})

describe("unresponsive stop notice", () => {
  const request: RunInterruptRequestItem = {
    ...BASE,
    id: "stop-1",
    runId: "r1",
    type: "run_interrupt_request",
    message: "Detener",
  }

  it("says Deteniendo without a force button before unresponsiveAt", () => {
    const notice = stopNoticeOf(stateWith([request]))
    expect(notice?.unresponsive).toBe(false)
    if (notice === null) throw new Error("no notice")
    const html = renderToStaticMarkup(
      createElement(RunStopNoticeView, {
        notice,
        now: Date.parse(BASE.startedAt) + 5_000,
        forcing: false,
        onForceStop: () => undefined,
      }),
    )
    expect(html).toContain("Deteniendo")
    expect(html).toContain("5 s")
    expect(html).not.toContain("Forzar detención")
  })

  it("offers Forzar detención once and disappears with run_interrupt_result", async () => {
    const unresponsive = { ...request, unresponsiveAt: "2026-01-01T00:00:10.000Z" }
    const notice = stopNoticeOf(stateWith([unresponsive]))
    if (notice === null) throw new Error("no notice")
    const view = (forcing: boolean): string =>
      renderToStaticMarkup(
        createElement(RunStopNoticeView, {
          notice,
          now: Date.parse(BASE.startedAt),
          forcing,
          onForceStop: () => undefined,
        }),
      )
    expect(view(false)).toContain("El agente no responde a Detener")
    expect(view(false)).toContain(
      "Puede estar corto de memoria. Forzar detención termina sus procesos.",
    )
    expect(view(false)).toContain("Forzar detención</button>")
    expect(view(true)).toMatch(
      /<button type="button" disabled=""[^>]*>Forzando detención…<\/button>/,
    )

    let release: (value: ControlResult) => void = () => undefined
    const forceStop = vi.fn(
      () =>
        new Promise<ControlResult>((resolve) => {
          release = resolve
        }),
    )
    const control = { ...fakeControl(), forceStop }
    const { forcer } = createTurnActions(control)
    expect(forcer.run()).toBe(true)
    expect(forcer.getState()).toBe(true)
    expect(forcer.run()).toBe(false)
    expect(forceStop).toHaveBeenCalledTimes(1)
    release(OK)
    await Promise.resolve()
    await Promise.resolve()
    expect(forcer.getState()).toBe(false)

    const result: RunInterruptResultItem = {
      ...BASE,
      id: "stop-1-result",
      runId: "r1",
      type: "run_interrupt_result",
    }
    expect(stopNoticeOf(stateWith([unresponsive, result]))).toBeNull()
  })
})

const QUEUE: readonly QueuedRun[] = [1, 2, 3, 4, 5].map((position) => ({
  runId: `q${position}`,
  text: `mensaje ${position}`,
  position,
}))

describe("queue control", () => {
  const view = (extra: Record<string, unknown> = {}): string =>
    renderToStaticMarkup(
      createElement(QueueControlView, {
        queue: QUEUE,
        held: false,
        supportsSteer: true,
        busyRuns: new Set<string>(),
        editingRunId: null,
        savingRunId: null,
        onPromote: () => undefined,
        onEdit: () => undefined,
        onCancelEdit: () => undefined,
        onRemove: () => undefined,
        ...extra,
      }),
    )

  it("shows the count, three rows and Mostrar más / menos", () => {
    const html = view()
    expect(html).toContain("5 en cola")
    expect(html.match(/<li /g)).toHaveLength(3)
    expect(html).toContain("Mostrar 2 más")
    expect(html).toContain("Mensaje en cola 1 de 5, no enviado")
    const expanded = view({ initialExpanded: true })
    expect(expanded.match(/<li /g)).toHaveLength(5)
    expect(expanded).toContain("Mostrar menos")
  })

  it("pauses, disables busy rows and Enviar ahora without steer", () => {
    const html = view({ held: true, supportsSteer: false, busyRuns: new Set(["q2"]) })
    expect(html).toContain("La cola está en pausa")
    expect(html).toContain('title="Este turno no admite dirigir mensajes"')
    expect(html).toContain(
      'data-run-id="q2" aria-describedby="queued-q2-position" aria-disabled="true"',
    )
    const editing = view({ editingRunId: "q1" })
    expect(editing).toContain("Editando en el compositor")
    expect(editing).toContain("Cancelar")
    expect(view({ editingRunId: "q1", savingRunId: "q1" })).toContain("Guardando")
  })

  it("promotes and cancels the right run once while busy", async () => {
    const control = fakeControl()
    const actions = createTurnActions(control)
    expect(actions.promote("q2")).toBe(true)
    expect(actions.promote("q2")).toBe(false)
    expect(control.promote).toHaveBeenCalledTimes(1)
    expect(control.promote).toHaveBeenCalledWith("q2")
    expect(actions.cancel("q3")).toBe(true)
    expect(control.cancel).toHaveBeenCalledWith("q3")
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(actions.queue.getState().size).toBe(0)
  })

  it("loads the queued text into the composer and Cancelar restores the draft", () => {
    const run = QUEUE[1] as QueuedRun
    const started = beginQueueEdit(null, "mi borrador", run)
    expect(started.draft).toBe("mensaje 2")
    const switched = beginQueueEdit(started.editing, started.draft, QUEUE[2] as QueuedRun)
    expect(cancelQueueEdit(switched.editing, switched.draft)).toBe("mi borrador")
  })
})

describe("provider banner", () => {
  it("names a provider without a session and offers Actualizar", () => {
    const banner = providerBannerOf(provider({ status: "error", auth: "unauthenticated" }))
    expect(banner?.title).toBe("Claude no tiene sesión iniciada")
    expect(banner?.text).toBe("Inicia sesión desde la CLI para autenticarte de nuevo.")
    expect(banner?.role).toBe("alert")
    expect(banner?.dismissLabel).toBe("Descartar error de Claude")
  })

  it("flags broken and unsupported versions and hides ready", () => {
    expect(
      providerBannerOf(provider({ compatibility: { status: "broken", message: "Falla" } }))?.title,
    ).toBe("La versión 2.1.0 de Claude es conocida por fallar")
    const unsupported = providerBannerOf(provider({ compatibility: { status: "unsupported" } }))
    expect(unsupported?.title).toBe("La versión 2.1.0 de Claude no está soportada")
    expect(unsupported?.tone).toBe("warning")
    expect(providerBannerOf(provider())).toBeNull()
    expect(providerBannerOf(provider({ status: "disabled" }))).toBeNull()
    const unverified = providerBannerOf(provider({ status: "warning", auth: "unknown" }))
    expect(unverified?.title).toBe("Estado del proveedor Claude")
    expect(unverified?.text).toBe("Claude tiene disponibilidad limitada.")
    expect(unverified?.role).toBe("status")
  })

  it("keys a dismissal by provider, status and message", () => {
    const first = providerBannerOf(provider({ status: "error", message: "uno" }))
    const second = providerBannerOf(provider({ status: "error", message: "dos" }))
    expect(first?.key).not.toBe(second?.key)
    expect(first?.text).toBe("uno")
  })
})

describe("turn errors", () => {
  const error = (overrides: Partial<ErrorItem>): ErrorItem => ({
    ...BASE,
    id: "e1",
    runId: "r1",
    type: "error",
    failure: { class: "provider_error", message: "Falló el proveedor" },
    ...overrides,
  })

  it("explains a usage limit with its reset time", () => {
    const resetAt = "2026-01-01T15:30:00.000Z"
    expect(
      errorText(error({ failure: { class: "usage_limit", message: "x", resetAt } }), "Claude"),
    ).toBe(`Claude se quedó sin uso · se restablece ${formatResetTime(resetAt)}`)
    expect(errorText(error({ failure: { class: "usage_limit", message: "x" } }), "Claude")).toBe(
      "Claude se quedó sin uso",
    )
  })

  it("counts retries and keeps transport messages", () => {
    expect(errorText(error({ retry: { attempt: 2, maxAttempts: 3 } }), "Claude")).toBe(
      "Reintento 2 de 3",
    )
    expect(
      errorText(
        error({ retry: { attempt: 1, maxAttempts: 3, retryDelayMs: 4_000 } }),
        "Claude",
        Date.parse(BASE.updatedAt) + 1_000,
      ),
    ).toBe("Reintento 1 de 3 · en 3 s")
    expect(
      errorText(error({ failure: { class: "transport_error", message: "Sin red" } }), "Claude"),
    ).toBe("Sin red")
  })

  it("recognises the rejected model only while it is the selected one", () => {
    const item = error({
      failure: {
        class: "provider_error",
        code: "modelNotFound",
        message: "Tu cuenta de Codex no admite el modelo «gpt-6.1-sol». Elige otro para continuar.",
      },
    })
    expect(rejectsModel(item, "gpt-6.1-sol")).toBe(true)
    expect(rejectsModel(item, "gpt-6-luna")).toBe(false)
    expect(rejectsModel(error({}), "gpt-6.1-sol")).toBe(false)
    expect(rejectsModel(null, "gpt-6.1-sol")).toBe(false)
  })

  it("draws the action that changes the model", () => {
    const html = renderToStaticMarkup(
      createElement(ErrorBannerView, {
        text: "x",
        action: { label: "Cambiar a GPT-6 Luna", onClick: () => undefined },
      }),
    )
    expect(html).toContain("Cambiar a GPT-6 Luna")
    expect(html).not.toContain("Descartar error")
  })

  it("picks the last error of the run", () => {
    const state = stateWith([error({ id: "e1" }), error({ id: "e2", ordinal: 2 })])
    expect(latestRunError(state, "r1")?.id).toBe("e2")
    expect(latestRunError(state, "r9")).toBeNull()
  })
})

describe("context meter", () => {
  it("formats tokens and colours the ring at 80 % and 95 %", () => {
    expect(contextMeterOf({ usedTokens: 950 }, true)?.label).toBe("950 tokens")
    expect(contextMeterOf({ usedTokens: 1_500, maxTokens: 12_000 }, true)?.label).toBe(
      "1.5k de 12k tokens de contexto (13 %)",
    )
    expect(contextMeterOf({ usedTokens: 1_000_000 }, true)?.label).toBe("1m tokens")
    expect(meterTone(79)).toBe("normal")
    expect(meterTone(80)).toBe("warning")
    expect(meterTone(95)).toBe("danger")
    expect(contextMeterOf({ usedTokens: 96, maxTokens: 100 }, true)?.tone).toBe("danger")
    expect(
      contextMeterOf({ usedTokens: 10, maxTokens: 100, autoCompactThreshold: 90 }, true)
        ?.thresholdPercent,
    ).toBe(90)
    expect(contextMeterOf({ usedTokens: 10, maxTokens: 100 }, false)).toBeNull()
  })

  it("labels the usage limit windows", () => {
    expect(limitLine({ label: "5-hour", usedPercent: 42, status: "allowed" })).toMatchObject({
      label: "5 horas",
      percent: "42 %",
      exhausted: false,
    })
    expect(limitLine({ label: "7-day Opus", status: "rejected" }).exhausted).toBe(true)
    expect(limitLine({ label: "Overage", status: "allowed" }).label).toBe("exceso")
  })
})
