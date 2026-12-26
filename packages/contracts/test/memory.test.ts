import { describe, expect, it } from "vitest"

import { MAX_MEMORY_QUERY_LENGTH, parseMemoryEntriesRequest } from "../src/memory.ts"

describe("the request for what is remembered", () => {
  it("keeps only the known fields", () => {
    expect(parseMemoryEntriesRequest({ query: "tono", project: "otro" })).toEqual({ query: "tono" })
    expect(parseMemoryEntriesRequest({ forget: "all" })).toEqual({ forget: "all" })
    expect(parseMemoryEntriesRequest({ forget: { kind: "memory", id: 3, project: "x" } })).toEqual({
      forget: { kind: "memory", id: 3 },
    })
  })

  it.each([
    null,
    "all",
    { clientId: "../otro" },
    { query: "x".repeat(MAX_MEMORY_QUERY_LENGTH + 1) },
    { forget: "everything" },
    { forget: null },
    { forget: { kind: "memory", id: -1 } },
    { forget: { kind: "project", id: 1 } },
  ])("refuses %j", (input) => {
    expect(parseMemoryEntriesRequest(input)).toBeUndefined()
  })
})
