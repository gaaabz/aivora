import { describe, expect, it } from "vitest"

import {
  type ComposerSlots,
  moveSlot,
  openSlot,
  slotEffects,
  waitingChat,
} from "../src/chat/composer-slots"
import { type ComposerStatus, submitComposer } from "../src/chat/composer-submit"
import { NEW_THREAD_KEY } from "../src/chat/new-chat-context"
import type { PromptBridge } from "../src/chat/send"

const REFUSAL = "Codex no admite este archivo."

function chat(initialId: string | null, initialDrafts: Record<string, string>) {
  const state = {
    activeId: initialId,
    slots: openSlot([], initialId ?? NEW_THREAD_KEY),
    drafts: { ...initialDrafts },
    statuses: {} as Record<string, ComposerStatus>,
    refused: [] as string[],
  }
  const show = (id: string | null): void => {
    state.activeId = id
    state.slots = openSlot(state.slots, id ?? NEW_THREAD_KEY)
  }
  const open = (id: string | null): void => {
    const from = state.activeId
    show(id)
    if (id === null) show(waitingChat(state.refused, from))
  }
  let answer: (ok: boolean) => void = () => undefined
  const bridge = {
    prompt: () =>
      new Promise((resolve) => {
        answer = (ok) =>
          resolve(
            ok
              ? { ok: true, stopReason: "accepted", usage: { tokens: 0, costUsd: 0 } }
              : { ok: false, refusal: { code: "validation_error", message: REFUSAL } },
          )
      }),
  } as unknown as PromptBridge
  const send = (text: string, threadId: string): Promise<boolean> =>
    submitComposer(text, bridge, {
      ...slotEffects({
        activeId: state.activeId,
        threadId,
        latest: () => state,
        setSlots: (update: (slots: ComposerSlots) => ComposerSlots) => {
          state.slots = update(state.slots)
        },
        setActiveId: show,
        setWaiting: (update) => {
          state.refused = [...update(state.refused)]
        },
        setDraft: (thread, value) => {
          state.drafts[thread] = value
        },
        setStatus: (thread, status) => {
          state.statuses[thread] = status
        },
      }),
      appendLocal: () => undefined,
    })
  return { state, open, send, refuse: () => answer(false), accept: () => answer(true) }
}

const slotOf = (slots: ComposerSlots, thread: string) =>
  slots.find((slot) => slot.thread === thread)?.id

describe("composer slots", () => {
  it("gives each conversation its own composer and keeps it when the user comes back", () => {
    const both = openSlot(openSlot([], "a"), "b")
    expect(both.map((slot) => slot.thread)).toEqual(["a", "b"])
    expect(new Set(both.map((slot) => slot.id)).size).toBe(2)
    expect(openSlot(both, "a")).toBe(both)
    expect(slotOf(moveSlot(both, "a", "c"), "c")).toBe(slotOf(both, "a"))
  })

  it("leaves a refusal in the conversation that sent the message", async () => {
    const { state, open, send, refuse } = chat("a", { a: "hola", b: "borrador de b" })
    const sending = send("hola", "a")
    open("b")
    refuse()
    expect(await sending).toBe(false)
    expect(state.activeId).toBe("b")
    expect(state.drafts).toEqual({ a: "hola", b: "borrador de b" })
    expect(state.statuses.a?.kind).toBe("refused")
    expect(state.statuses.b).toBeUndefined()
  })

  it("brings a refused new chat back with the same composer", async () => {
    const { state, send, refuse } = chat(null, { new: "hola" })
    const composer = slotOf(state.slots, NEW_THREAD_KEY)
    const sending = send("hola", "new-1")
    expect(state.activeId).toBe("new-1")
    expect(slotOf(state.slots, "new-1")).toBe(composer)
    expect(state.drafts.new).toBe("")
    refuse()
    await sending
    expect(state.activeId).toBeNull()
    expect(slotOf(state.slots, NEW_THREAD_KEY)).toBe(composer)
    expect(state.drafts.new).toBe("hola")
    expect(state.statuses.new?.kind).toBe("refused")
  })

  it("keeps a refused new chat for later when the user is in another conversation", async () => {
    const { state, open, send, refuse } = chat(null, { new: "hola" })
    const sending = send("hola", "new-1")
    open("b")
    refuse()
    await sending
    expect(state.activeId).toBe("b")
    expect(state.drafts.new).toBe("hola")
    expect(state.drafts.b).toBeUndefined()
  })

  it("does not pull the user out of another conversation when a second new chat is open", async () => {
    const { state, open, send, refuse } = chat(null, { new: "hola" })
    const sending = send("hola", "new-1")
    open(null)
    state.drafts.new = "otra idea"
    open("b")
    refuse()
    await sending
    expect(state.activeId).toBe("b")
    expect(state.drafts).toEqual({ new: "otra idea", "new-1": "hola" })
    expect(state.refused).toEqual(["new-1"])
  })

  it("does not overwrite a second new chat with the refused one", async () => {
    const { state, open, send, refuse } = chat(null, { new: "hola" })
    const sending = send("hola", "new-1")
    open(null)
    state.drafts.new = "otra idea"
    refuse()
    await sending
    expect(state.activeId).toBe("new-1")
    expect(state.drafts).toEqual({ new: "otra idea", "new-1": "hola" })
    expect(state.statuses["new-1"]?.kind).toBe("refused")
  })

  it("keeps every refused new chat within reach of the new chat button", async () => {
    const { state, open, send, refuse } = chat(null, { new: "primera" })
    const first = send("primera", "new-1")
    open(null)
    state.drafts.new = "segunda"
    refuse()
    await first
    expect(state.activeId).toBe("new-1")

    open("b")
    open(null)
    expect(state.activeId).toBe("new-1")
    expect(state.drafts["new-1"]).toBe("primera")
    open(null)
    expect(state.activeId).toBeNull()
    expect(state.drafts.new).toBe("segunda")
    open("b")
    open(null)
    expect(state.activeId).toBe("new-1")
  })

  it("keeps two new chats refused one after the other", async () => {
    const { state, open, send, refuse } = chat(null, { new: "primera" })
    const first = send("primera", "new-1")
    open(null)
    state.drafts.new = "segunda"
    refuse()
    await first
    open(null)
    const second = send("segunda", "new-2")
    open(null)
    refuse()
    await second
    const seen = new Set<string>()
    open("b")
    for (let turn = 0; turn < 3; turn += 1) {
      open(null)
      seen.add(state.drafts[state.activeId ?? NEW_THREAD_KEY] ?? "")
    }
    expect([...seen]).toEqual(expect.arrayContaining(["primera", "segunda"]))
  })

  it("stops bringing back a refused chat once its message is accepted", async () => {
    const { state, open, send, refuse, accept } = chat(null, { new: "primera" })
    const first = send("primera", "new-1")
    open(null)
    refuse()
    await first
    const again = send("primera", "new-1")
    accept()
    expect(await again).toBe(true)
    open("b")
    open(null)
    expect(state.activeId).toBeNull()
  })
})
