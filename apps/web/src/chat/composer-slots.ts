import { type ComposerEffects, type ComposerStatus, IDLE } from "./composer-submit"
import { NEW_THREAD_KEY } from "./new-chat-context"

export interface ComposerSlot {
  readonly id: number
  readonly thread: string
}

export type ComposerSlots = readonly ComposerSlot[]

export function openSlot(slots: ComposerSlots, thread: string): ComposerSlots {
  return slots.some((slot) => slot.thread === thread)
    ? slots
    : [...slots, { id: slots.length, thread }]
}

export function moveSlot(slots: ComposerSlots, from: string, to: string): ComposerSlots {
  return slots.map((slot) => (slot.thread === from ? { ...slot, thread: to } : slot))
}

export function waitingChat(waiting: readonly string[], from: string | null): string | null {
  return waiting[from === null ? 0 : waiting.indexOf(from) + 1] ?? null
}

export interface SlotEffectsInput {
  readonly activeId: string | null
  readonly threadId: string
  readonly latest: () => { readonly slots: ComposerSlots; readonly activeId: string | null }
  readonly setSlots: (update: (slots: ComposerSlots) => ComposerSlots) => void
  readonly setActiveId: (id: string | null) => void
  readonly setWaiting: (update: (waiting: readonly string[]) => readonly string[]) => void
  readonly setDraft: (thread: string, text: string) => void
  readonly setStatus: (thread: string, status: ComposerStatus) => void
}

export function slotEffects({
  activeId,
  threadId,
  latest,
  setSlots,
  setActiveId,
  setWaiting,
  setDraft,
  setStatus,
}: SlotEffectsInput): Omit<ComposerEffects, "appendLocal"> {
  const starting = activeId === null
  let home = threadId
  return {
    begin: () => {
      if (!starting) return
      setSlots((slots) => moveSlot(slots, NEW_THREAD_KEY, threadId))
      setDraft(NEW_THREAD_KEY, "")
      setStatus(NEW_THREAD_KEY, IDLE)
      if (latest().activeId === null) setActiveId(threadId)
    },
    abort: () => {
      if (!starting) return
      const now = latest()
      if (now.slots.some((slot) => slot.thread === NEW_THREAD_KEY)) {
        setWaiting((waiting) => [...waiting, threadId])
        if (now.activeId === null) setActiveId(threadId)
        return
      }
      home = NEW_THREAD_KEY
      setSlots((slots) => moveSlot(slots, threadId, NEW_THREAD_KEY))
      if (now.activeId === threadId) setActiveId(null)
    },
    clear: () => setDraft(home, ""),
    restore: (text) => setDraft(home, text),
    setStatus: (status) => {
      if (status.kind === "note") {
        setWaiting((waiting) => waiting.filter((thread) => thread !== threadId))
      }
      setStatus(home, status)
    },
  }
}
