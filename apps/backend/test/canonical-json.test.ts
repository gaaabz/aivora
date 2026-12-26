import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { argumentsDigest, canonicalJson } from "../src/canonical-json.ts"

/**
 * S4 d / T5: the canonical form the audit's arguments digest is taken over. Everything goes
 * through the two exported functions; nothing here reaches into the serializer.
 */

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

describe("canonical JSON is key-sorted and compact", () => {
  it("sorts keys by code unit at every depth", () => {
    const canonical = canonicalJson({ b: { d: 1, c: 2 }, a: 3, B: 4 })

    expect(canonical).toBe('{"B":4,"a":3,"b":{"c":2,"d":1}}')
  })

  it("keeps array order, because order is part of the arguments", () => {
    expect(canonicalJson([{ b: 1, a: 2 }, 3, "x"])).toBe('[{"a":2,"b":1},3,"x"]')
  })

  it("writes exactly what JSON writes: no whitespace, JSON string escaping", () => {
    const canonical = canonicalJson({ note: 'line\n"quoted"\ttab', path: "artifacts/launch.md" })

    expect(canonical).toBe(
      `{"note":${JSON.stringify('line\n"quoted"\ttab')},"path":"artifacts/launch.md"}`,
    )
  })

  it("carries null, booleans, numbers and empty containers", () => {
    expect(canonicalJson({ a: null, b: true, c: false, d: 0, e: -1.5, f: {}, g: [] })).toBe(
      '{"a":null,"b":true,"c":false,"d":0,"e":-1.5,"f":{},"g":[]}',
    )
  })

  it("omits an undefined object property and writes an undefined array element as null", () => {
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}')
    expect(canonicalJson([undefined, 1])).toBe("[null,1]")
  })
})

describe("the arguments digest", () => {
  it("is 64 lowercase hex characters", () => {
    expect(argumentsDigest({ any: ["thing", 1] })).toMatch(/^[0-9a-f]{64}$/)
  })

  it("does not depend on the order the caller wrote the keys in", () => {
    const first = argumentsDigest({ a: 1, b: { d: 4, c: 3 } })
    const second = argumentsDigest({ b: { c: 3, d: 4 }, a: 1 })

    expect(first).toBe(second)
    expect(first).toBe(sha256('{"a":1,"b":{"c":3,"d":4}}'))
  })

  it("changes when any value changes, which is what makes it evidence", () => {
    expect(argumentsDigest({ path: "artifacts/a.md" })).not.toBe(
      argumentsDigest({ path: "artifacts/b.md" }),
    )
  })

  it("refuses a value JSON cannot carry, naming the path and never the value", () => {
    const secretish = 987654321n
    let thrown: Error | undefined
    try {
      argumentsDigest({ nested: { token: secretish } })
    } catch (error) {
      thrown = error as Error
    }

    expect(thrown).toBeInstanceOf(TypeError)
    expect(thrown?.message).toContain("arguments.nested.token")
    expect(thrown?.message).not.toContain("987654321")
  })

  it("refuses a circular argument instead of looping forever", () => {
    const circular: Record<string, unknown> = { name: "loop" }
    circular.self = circular

    expect(() => argumentsDigest(circular)).toThrow(/circular/)
  })
})
