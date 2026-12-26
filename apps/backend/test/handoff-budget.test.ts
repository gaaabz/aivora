import { describe, expect, it } from "vitest"
import {
  currentMessageBytes,
  HandoffBudgetError,
  handoffBudget,
  messageCost,
  selectHistory,
  tokenCapFromEnv,
  utf8Bytes,
} from "../src/session/handoff-budget.ts"
import {
  coverageFooter,
  coverageHeader,
  type HistoricalMessage,
} from "../src/session/handoff-history.ts"

function message(itemId: string, role: "user" | "assistant", text: string): HistoricalMessage {
  return {
    itemId,
    runId: "run-1",
    role,
    kind: role === "user" ? "user_message" : "assistant_message",
    text,
    status: "completed",
  }
}

describe("token cap", () => {
  it("defaults and clamps AIVORA_CONTEXT_HANDOFF_TOKEN_CAP to 1024-64000", () => {
    expect(tokenCapFromEnv({})).toBe(16_000)
    expect(tokenCapFromEnv({ AIVORA_CONTEXT_HANDOFF_TOKEN_CAP: "abc" })).toBe(16_000)
    expect(tokenCapFromEnv({ AIVORA_CONTEXT_HANDOFF_TOKEN_CAP: "10" })).toBe(1_024)
    expect(tokenCapFromEnv({ AIVORA_CONTEXT_HANDOFF_TOKEN_CAP: "999999" })).toBe(64_000)
    expect(tokenCapFromEnv({ AIVORA_CONTEXT_HANDOFF_TOKEN_CAP: "2048" })).toBe(2_048)
  })
})

describe("budget", () => {
  it("assumes a 128000 window without any reported window", () => {
    const budget = handoffBudget({ env: {}, currentText: "hi" })
    expect(budget.windowTokens).toBe(128_000)
    expect(budget.byteCap).toBe(64_000)
  })

  it("uses the smallest known window", () => {
    const budget = handoffBudget({
      env: {},
      currentText: "hi",
      catalogWindowTokens: 200_000,
      reportedMaxTokens: 90_000,
      autoCompactThreshold: 80_000,
    })
    expect(budget.windowTokens).toBe(80_000)
  })

  it("reserves attachment bytes and never goes below zero", () => {
    expect(
      currentMessageBytes({
        env: {},
        currentText: "hi",
        attachments: [{ kind: "image" }, { kind: "other" }],
      }),
    ).toBe(utf8Bytes(JSON.stringify("hi")) + 8_192 + 4_096)
    const budget = handoffBudget({ env: {}, currentText: "x".repeat(500_000) })
    expect(budget.availableBytes).toBe(0)
  })

  it("caps the byte budget at four times the token cap", () => {
    const budget = handoffBudget({
      env: { AIVORA_CONTEXT_HANDOFF_TOKEN_CAP: "1024" },
      currentText: "hi",
    })
    expect(budget.byteCap).toBe(4_096)
    expect(budget.availableBytes).toBeLessThanOrEqual(4_096)
  })
})

describe("selectHistory", () => {
  const messages = [
    message("u1", "user", "original request"),
    message("a1", "assistant", "first answer"),
    message("u2", "user", "second question"),
    message("a2", "assistant", "second answer"),
  ]
  const header = coverageHeader({
    threadId: "main",
    fromOrdinal: 1,
    toOrdinal: 1,
    firstItemId: "u1",
    lastItemId: "a2",
  })
  const worstFooter = coverageFooter({
    selectedCount: messages.length,
    omittedIds: messages.map((entry) => entry.itemId),
  })
  const reserve = utf8Bytes(`${header}\n\n${worstFooter}`)

  function budget(availableBytes: number) {
    return { tokenCap: 16_000, byteCap: 64_000, windowTokens: 128_000, availableBytes }
  }

  it("selects everything when it fits", () => {
    const result = selectHistory({
      messages,
      threadId: "main",
      fromOrdinal: 1,
      toOrdinal: 1,
      budget: budget(64_000),
    })
    expect(result.selected.map((entry) => entry.itemId)).toEqual(["u1", "a1", "u2", "a2"])
    expect(result.omittedIds).toEqual([])
  })

  it("keeps the last user, last assistant and first user by priority, omitting whole messages", () => {
    const [firstUser, , secondUser, secondAssistant] = messages
    if (firstUser === undefined || secondUser === undefined || secondAssistant === undefined) {
      throw new Error("missing fixture messages")
    }
    const room =
      reserve +
      messageCost(secondAssistant, "main") +
      messageCost(secondUser, "main") +
      messageCost(firstUser, "main")
    const result = selectHistory({
      messages,
      threadId: "main",
      fromOrdinal: 1,
      toOrdinal: 1,
      budget: budget(room),
    })
    expect(result.selected.map((entry) => entry.itemId)).toEqual(["u1", "u2", "a2"])
    expect(result.omittedIds).toEqual(["a1"])
  })

  it("reserves the footer with a two-digit selected count when 10+ messages are selected", () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      message(`m${index + 1}`, index % 2 === 0 ? "user" : "assistant", `message ${index + 1}`),
    )
    const manyHeader = coverageHeader({
      threadId: "main",
      fromOrdinal: 1,
      toOrdinal: 1,
      firstItemId: "m1",
      lastItemId: "m12",
    })
    const reservedFooter = coverageFooter({
      selectedCount: many.length,
      omittedIds: many.map((entry) => entry.itemId),
    })
    const reserved = utf8Bytes(`${manyHeader}\n\n${reservedFooter}`)
    const totalCost = many.reduce((total, entry) => total + messageCost(entry, "main"), 0)
    const result = selectHistory({
      messages: many,
      threadId: "main",
      fromOrdinal: 1,
      toOrdinal: 1,
      budget: budget(reserved + totalCost),
    })
    expect(result.selected).toHaveLength(12)
    expect(result.omittedIds).toEqual([])
    expect(() =>
      selectHistory({
        messages: many,
        threadId: "main",
        fromOrdinal: 1,
        toOrdinal: 1,
        budget: budget(reserved + totalCost - 1),
      }),
    ).not.toThrow(HandoffBudgetError)
    expect(() =>
      selectHistory({
        messages: many,
        threadId: "main",
        fromOrdinal: 1,
        toOrdinal: 1,
        budget: budget(reserved - 1),
      }),
    ).toThrow(HandoffBudgetError)
  })

  it("fails when even the coverage header does not fit", () => {
    expect(() =>
      selectHistory({
        messages,
        threadId: "main",
        fromOrdinal: 1,
        toOrdinal: 1,
        budget: budget(1),
      }),
    ).toThrow(HandoffBudgetError)
    expect(() =>
      selectHistory({
        messages,
        threadId: "main",
        fromOrdinal: 1,
        toOrdinal: 1,
        budget: budget(1),
      }),
    ).toThrow(
      "La petición deja muy poco contexto para un traspaso entre proveedores. Acórtala o usa un modelo con más contexto; la petición actual no se ha truncado.",
    )
  })
})
