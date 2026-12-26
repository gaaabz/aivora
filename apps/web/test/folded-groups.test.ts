import { describe, expect, it } from "vitest"

import {
  chatToReveal,
  readFoldedGroups,
  saveFoldedGroups,
  withFold,
} from "../src/sidebar/folded-groups"

function memoryStorage(initial?: string): Storage {
  let stored = initial ?? null
  return {
    getItem: () => stored,
    setItem: (_key: string, value: string) => {
      stored = value
    },
  } as unknown as Storage
}

describe("the folded groups", () => {
  it("are remembered", () => {
    const storage = memoryStorage()
    saveFoldedGroups(storage, ["gd", ":none"])
    expect(readFoldedGroups(storage)).toEqual(["gd", ":none"])
  })

  it("start open when the stored data is missing or invalid", () => {
    expect(readFoldedGroups(undefined)).toEqual([])
    for (const stored of [undefined, "", "{", "null", "7", '{"gd":true}']) {
      expect(readFoldedGroups(memoryStorage(stored))).toEqual([])
    }
    expect(readFoldedGroups(memoryStorage('["gd",3,null]'))).toEqual(["gd"])
  })

  it("fold and unfold without repeating a group", () => {
    expect(withFold(["gd"], "ca", true)).toEqual(["gd", "ca"])
    expect(withFold(["gd"], "gd", true)).toEqual(["gd"])
    expect(withFold(["gd", "ca"], "gd", false)).toEqual(["ca"])
  })

  it("unfold for a chat the person opens, not for the one of the start", () => {
    expect(chatToReveal(null, "main")).toBe("main")
    expect(chatToReveal("main", "main")).toBe("main")
    expect(chatToReveal("main", null)).toBeNull()
    expect(chatToReveal("t1", "main")).toBeNull()
  })
})
