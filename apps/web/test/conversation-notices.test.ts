import type { RunStatus } from "@aivora/contracts"
import { describe, expect, it, vi } from "vitest"

import { requestConversationChange } from "../src/sidebar/conversation-actions"
import { channelsFor, noticesOf, statusesOf } from "../src/sidebar/conversation-notices-model"

const kindAfter = (before: RunStatus | undefined, status: RunStatus) =>
  noticesOf(before === undefined ? new Map() : statusesOf([{ id: "main", status: before }]), [
    { id: "main", title: "Uno", status },
  ])[0]?.kind

describe("conversation notices", () => {
  it("tells when an agent ends, fails or asks", () => {
    expect(kindAfter("running", "completed")).toBe("done")
    expect(kindAfter("running", "failed")).toBe("failed")
    expect(kindAfter("running", "waiting")).toBe("input")
  })

  it("stays quiet for old chats, repeats and stops made by the user", () => {
    expect(kindAfter(undefined, "completed")).toBeUndefined()
    expect(kindAfter("completed", "completed")).toBeUndefined()
    expect(kindAfter("running", "interrupted")).toBeUndefined()
    expect(kindAfter("interrupted", "completed")).toBeUndefined()
  })

  it("never tells about the chat on screen in the focused window", () => {
    expect(channelsFor({ focused: true, onScreen: true }, "both", true)).toEqual({
      sound: false,
      system: false,
      inApp: false,
    })
  })

  it("uses the app notice with focus and the system one without it", () => {
    expect(channelsFor({ focused: true, onScreen: false }, "both", true)).toEqual({
      sound: true,
      system: false,
      inApp: true,
    })
    expect(channelsFor({ focused: false, onScreen: true }, "system", true)).toEqual({
      sound: false,
      system: true,
      inApp: false,
    })
    expect(channelsFor({ focused: false, onScreen: false }, "off", true)).toEqual({
      sound: false,
      system: false,
      inApp: false,
    })
  })
})

describe("conversation changes", () => {
  it("asks the bridge and shows the reason of a refusal", async () => {
    const session = {
      archive: vi.fn(async () => ({ ok: true })),
      remove: vi.fn(async () => ({
        ok: false,
        refusal: { code: "validation_error", message: "Está trabajando." },
      })),
    }
    expect(await requestConversationChange({ session }, { kind: "archive", id: "main" })).toBeNull()
    expect(await requestConversationChange({ session }, { kind: "restore", id: "main" })).toBeNull()
    expect(session.archive.mock.calls).toEqual([
      ["main", true],
      ["main", false],
    ])
    expect(await requestConversationChange({ session }, { kind: "delete", id: "main" })).toBe(
      "Está trabajando.",
    )
    expect(await requestConversationChange({}, { kind: "delete", id: "main" })).toContain(
      "No se pudo",
    )
  })
})
