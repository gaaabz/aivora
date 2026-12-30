import { describe, expect, it } from "vitest"

import {
  isMemoryAction,
  MAX_MEMORY_QUERY_LENGTH,
  MEMORY_LESSON_LIMITS,
  parseMemoryEntriesRequest,
} from "../src/memory.ts"

const EDIT = { id: 3, revision: 2, title: "Tono", text: "Cercano" }

describe("the actions of the memory", () => {
  it("accepts a new search and refuses an unknown action", () => {
    expect(isMemoryAction("look")).toBe(true)
    expect(isMemoryAction("approve")).toBe(false)
  })
})

describe("the request for what is remembered", () => {
  it("keeps only the known fields", () => {
    expect(parseMemoryEntriesRequest({ query: "tono", project: "otro" })).toEqual({ query: "tono" })
    expect(parseMemoryEntriesRequest({ forget: "all" })).toEqual({ forget: "all" })
    expect(parseMemoryEntriesRequest({ forget: { kind: "memory", id: 3, project: "x" } })).toEqual({
      forget: { kind: "memory", id: 3 },
    })
  })

  it("keeps a known view", () => {
    for (const view of ["pending", "approved", "memories"]) {
      expect(parseMemoryEntriesRequest({ clientId: "sol", view })).toEqual({
        clientId: "sol",
        view,
      })
    }
  })

  it("keeps the review of one lesson of a client", () => {
    const approve = { id: 3, revision: 2 }
    expect(
      parseMemoryEntriesRequest({ clientId: "sol", approve: { ...approve, author: "Otro" } }),
    ).toEqual({ clientId: "sol", approve })
    expect(
      parseMemoryEntriesRequest({ clientId: "sol", edit: { ...EDIT, title: " Tono " } }),
    ).toEqual({ clientId: "sol", edit: EDIT })
  })

  it.each([
    { approve: { id: 3, revision: 2 } },
    { edit: EDIT },
    { clientId: "sol", approve: { id: 3 } },
    { clientId: "sol", approve: null },
    { clientId: "sol", approve: { id: 3, revision: 2 }, edit: EDIT },
    { clientId: "sol", approve: { id: 3, revision: 2 }, forget: "all" },
    { clientId: "sol", edit: { ...EDIT, title: " " } },
    { clientId: "sol", edit: { ...EDIT, text: "x".repeat(MEMORY_LESSON_LIMITS.textLength + 1) } },
    null,
    "all",
    { clientId: "../otro" },
    { query: "x".repeat(MAX_MEMORY_QUERY_LENGTH + 1) },
    { forget: "everything" },
    { clientId: "sol", view: "all" },
    { forget: null },
    { forget: { kind: "memory", id: -1 } },
    { forget: { kind: "project", id: 1 } },
  ])("refuses %j", (input) => {
    expect(parseMemoryEntriesRequest(input)).toBeUndefined()
  })
})
