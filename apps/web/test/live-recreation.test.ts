import type { TurnItem } from "@aivora/contracts"
import { describe, expect, it } from "vitest"

import { withRecreationRows } from "../src/chat/live-recreation"
import { projectProviderRows } from "../src/chat/provider-rows"
import { reduceProviderEvents } from "../src/chat/provider-state"

const AT = "2026-12-22T10:00:00.000Z"

const design = (ordinal: number, recreates: string | undefined, output: unknown) =>
  ({
    id: `i${ordinal}`,
    runId: "r1",
    ordinal,
    status: "completed",
    startedAt: AT,
    completedAt: AT,
    updatedAt: AT,
    type: "dynamic_tool",
    name: ordinal % 2 === 0 ? "create_design" : "mcp__aivora_app__create_design",
    input: recreates === undefined ? { pieceId: "p1" } : { recreates },
    output,
  }) as TurnItem

const rowsOf = (items: readonly TurnItem[], clientId?: string) => {
  const state = reduceProviderEvents(
    items.map((item, index) => ({ seq: index + 1, type: "item.upserted" as const, item })),
  )
  return withRecreationRows(projectProviderRows(state), state.items, clientId)
}

describe("recreations in the chat", () => {
  const ITEMS = [
    design(1, "post-1", '{"recreationId":"copy-1"}'),
    design(2, "post-1", [{ type: "inputText", text: '{"recreationId":"copy-2"}' }]),
    design(3, "post-2", '{"recreationId":"copy-3"}'),
    design(4, "post-3", '{"error":"check_failed"}'),
  ]

  it("shows each post once with its kept version, for Claude and for Codex", () => {
    const cards = rowsOf(ITEMS, "c1").filter(({ kind }) => kind === "provider-recreation")
    expect(cards).toMatchObject([
      {
        clientId: "c1",
        pairs: [
          { original: "post-1", copy: "copy-2" },
          { original: "post-2", copy: "copy-3" },
        ],
      },
    ])
  })

  it("adds nothing for a normal design or without a client", () => {
    const kinds = (items: readonly TurnItem[], clientId?: string) =>
      rowsOf(items, clientId).map(({ kind }) => kind)
    expect(kinds([design(1, undefined, '{"imageId":"x"}')], "c1")).toEqual(["provider-work-group"])
    expect(kinds(ITEMS)).not.toContain("provider-recreation")
  })
})
