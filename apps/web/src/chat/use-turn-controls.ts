import type { PromptReference, UserMessageAttachment } from "@aivora/contracts"
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react"

import type { ComposerFile } from "./attachments"
import type { DispatchMode } from "./dispatch-mode"
import type { ProviderState } from "./provider-state"
import type { PromptTurn } from "./send"

export type ControlError =
  | "nothing_to_stop"
  | "steer_unsupported"
  | "run_not_queued"
  | "unavailable"
  | "failed"

export type ControlResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: ControlError; readonly message?: string }

export interface SessionControl {
  prompt(
    text: string,
    dispatch: DispatchMode,
    files?: readonly ComposerFile[],
  ): Promise<ControlResult>
  interrupt(): Promise<ControlResult>
  forceStop(): Promise<ControlResult>
  promote(runId: string): Promise<ControlResult>
  edit(runId: string, text: string, references?: readonly PromptReference[]): Promise<ControlResult>
  cancel(runId: string): Promise<ControlResult>
  resume(): Promise<ControlResult>
}

export interface QueuedRun {
  readonly runId: string
  readonly text: string
  readonly position: number
  readonly attachments?: readonly UserMessageAttachment[]
  readonly references?: readonly PromptReference[]
}

export interface TurnSnapshot {
  readonly state: ProviderState
  readonly activeRunId: string | null
  readonly supportsSteer: boolean
  readonly queue: readonly QueuedRun[]
  readonly queueHeld: boolean
  readonly backgroundWork?: boolean
}

export interface TurnSource {
  readonly control: SessionControl
  readonly snapshot: TurnSnapshot
  readonly setTurn?: (turn: PromptTurn | undefined) => void
}

export const TurnSourceContext = createContext<TurnSource | null>(null)

export function useTurnSource(): TurnSource | null {
  return useContext(TurnSourceContext)
}

export interface Timers {
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export const REAL_TIMERS: Timers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export const STOP_TIMEOUT_MS = 10_000
export const LANDED_GUARD_MS = 500

export type StopPhase = "idle" | "pending" | "timedOut" | "landed"

interface Store<T> {
  readonly getState: () => T
  readonly subscribe: (listener: () => void) => () => void
}

function createStore<T>(initial: T): Store<T> & { set(next: T): void } {
  let state = initial
  const listeners = new Set<() => void>()
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set(next) {
      state = next
      for (const listener of listeners) listener()
    },
  }
}

export interface StopController extends Store<StopPhase> {
  stop(): boolean
  runEnded(): void
  dispose(): void
}

export interface StopControllerOptions {
  readonly interrupt: () => Promise<ControlResult>
  readonly timers?: Timers
  readonly timeoutMs?: number
  readonly guardMs?: number
}

export function createStopController(options: StopControllerOptions): StopController {
  const timers = options.timers ?? REAL_TIMERS
  const store = createStore<StopPhase>("idle")
  let timer: unknown = null

  const clear = (): void => {
    if (timer !== null) timers.clearTimeout(timer)
    timer = null
  }

  const stop = (): boolean => {
    const phase = store.getState()
    if (phase === "pending" || phase === "landed") return false
    clear()
    store.set("pending")
    timer = timers.setTimeout(() => {
      timer = null
      if (store.getState() === "pending") store.set("timedOut")
    }, options.timeoutMs ?? STOP_TIMEOUT_MS)
    void options.interrupt().then(
      (result) => {
        if (!result.ok && result.error !== "nothing_to_stop" && store.getState() === "pending") {
          clear()
          store.set("timedOut")
        }
      },
      () => {
        if (store.getState() === "pending") {
          clear()
          store.set("timedOut")
        }
      },
    )
    return true
  }

  const runEnded = (): void => {
    const phase = store.getState()
    if (phase !== "pending" && phase !== "timedOut") return
    clear()
    store.set("landed")
    timer = timers.setTimeout(() => {
      timer = null
      store.set("idle")
    }, options.guardMs ?? LANDED_GUARD_MS)
  }

  return { getState: store.getState, subscribe: store.subscribe, stop, runEnded, dispose: clear }
}

export interface OnceAction extends Store<boolean> {
  run(): boolean
}

export function createOnceAction(action: () => Promise<unknown>): OnceAction {
  const store = createStore(false)
  return {
    getState: store.getState,
    subscribe: store.subscribe,
    run() {
      if (store.getState()) return false
      store.set(true)
      void action()
        .catch(() => undefined)
        .finally(() => store.set(false))
      return true
    },
  }
}

export interface QueueActions extends Store<ReadonlySet<string>> {
  run(runId: string, action: () => Promise<unknown>): boolean
}

export function createQueueActions(): QueueActions {
  const store = createStore<ReadonlySet<string>>(new Set())
  const update = (runId: string, busy: boolean): void => {
    const next = new Set(store.getState())
    if (busy) next.add(runId)
    else next.delete(runId)
    store.set(next)
  }
  return {
    getState: store.getState,
    subscribe: store.subscribe,
    run(runId, action) {
      if (store.getState().has(runId)) return false
      update(runId, true)
      void action()
        .catch(() => undefined)
        .finally(() => update(runId, false))
      return true
    },
  }
}

const NO_CONTROL: SessionControl = {
  prompt: async () => ({ ok: false, error: "unavailable" }),
  interrupt: async () => ({ ok: false, error: "unavailable" }),
  forceStop: async () => ({ ok: false, error: "unavailable" }),
  promote: async () => ({ ok: false, error: "unavailable" }),
  edit: async () => ({ ok: false, error: "unavailable" }),
  cancel: async () => ({ ok: false, error: "unavailable" }),
  resume: async () => ({ ok: false, error: "unavailable" }),
}

export interface TurnActions {
  readonly control: SessionControl
  readonly stopper: StopController
  readonly forcer: OnceAction
  readonly queue: QueueActions
  readonly promote: (runId: string) => boolean
  readonly cancel: (runId: string) => boolean
}

export function createTurnActions(
  control: SessionControl | undefined,
  timers: Timers = REAL_TIMERS,
): TurnActions {
  const target = control ?? NO_CONTROL
  const queue = createQueueActions()
  return {
    control: target,
    stopper: createStopController({ interrupt: () => target.interrupt(), timers }),
    forcer: createOnceAction(() => target.forceStop()),
    queue,
    promote: (runId) => queue.run(runId, () => target.promote(runId)),
    cancel: (runId) => queue.run(runId, () => target.cancel(runId)),
  }
}

export interface QueueEdit {
  readonly run: QueuedRun
  readonly saved: string
  readonly savedReferences?: readonly PromptReference[]
}

export function beginQueueEdit(
  current: QueueEdit | null,
  draft: string,
  run: QueuedRun,
  references?: readonly PromptReference[],
): { readonly editing: QueueEdit; readonly draft: string } {
  const savedReferences = current === null ? references : current.savedReferences
  return {
    editing: {
      run,
      saved: current?.saved ?? draft,
      ...(savedReferences === undefined ? {} : { savedReferences }),
    },
    draft: run.text,
  }
}

export function cancelQueueEdit(current: QueueEdit | null, draft: string): string {
  return current === null ? draft : current.saved
}

export interface TurnControls {
  readonly control: SessionControl
  readonly stopPhase: StopPhase
  readonly stop: () => boolean
  readonly forcing: boolean
  readonly forceStop: () => boolean
  readonly busyRuns: ReadonlySet<string>
  readonly promote: (runId: string) => boolean
  readonly cancel: (runId: string) => boolean
  readonly resume: () => Promise<ControlResult>
}

export function useTurnControls(
  control: SessionControl | undefined,
  running: boolean,
  backgroundWork = false,
  timers: Timers = REAL_TIMERS,
): TurnControls {
  const actions = useMemo(() => createTurnActions(control, timers), [control, timers])
  const { stopper, forcer, queue } = actions
  const stopPhase = useSyncExternalStore(stopper.subscribe, stopper.getState, stopper.getState)
  const forcing = useSyncExternalStore(forcer.subscribe, forcer.getState, forcer.getState)
  const busyRuns = useSyncExternalStore(queue.subscribe, queue.getState, queue.getState)

  useEffect(() => {
    if (!running) stopper.runEnded()
  }, [running, stopper])
  useEffect(() => {
    if (!running && !backgroundWork) stopper.runEnded()
  }, [running, backgroundWork, stopper])
  useEffect(() => () => stopper.dispose(), [stopper])

  return {
    control: actions.control,
    stopPhase,
    stop: stopper.stop,
    forcing,
    forceStop: forcer.run,
    busyRuns,
    promote: actions.promote,
    cancel: actions.cancel,
    resume: () => actions.control.resume(),
  }
}
