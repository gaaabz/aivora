import { describe, expect, it } from "vitest"
import { isVaultConsumerPurpose, parseVaultCommand, VAULT_LIMITS } from "../src/index.ts"

const DRAFT = { kind: "create", name: "Gemini", purpose: "media.google", value: "invented-value" }

describe("the vault commands", () => {
  it("cleans the name and the value and drops unknown fields", () => {
    expect(
      parseVaultCommand({ ...DRAFT, name: "  Mi   Gemini ", value: " invented-value\n", extra: 1 }),
    ).toEqual({ ok: true, value: { ...DRAFT, name: "Mi Gemini" } })
  })

  it("refuses what it cannot store and never repeats the value", () => {
    for (const change of [
      { value: "" },
      { value: "invented-value".repeat(VAULT_LIMITS.valueLength) },
      { name: "" },
      { name: "clave invented-value" },
      { purpose: "constructor" },
      { clientId: "../otro" },
    ]) {
      const parsed = parseVaultCommand({ ...DRAFT, ...change })
      expect(parsed.ok, JSON.stringify(change).slice(0, 60)).toBe(false)
      expect(JSON.stringify(parsed)).not.toContain("invented-value")
    }
    expect(parseVaultCommand({ kind: "reveal", id: "a" }).ok).toBe(false)
    expect(parseVaultCommand({ kind: "confirm", id: "a" }).ok).toBe(false)
  })

  it("never treats the generic purpose as something a program can ask for", () => {
    expect(isVaultConsumerPurpose("media.google")).toBe(true)
    expect(isVaultConsumerPurpose("other")).toBe(false)
  })
})
