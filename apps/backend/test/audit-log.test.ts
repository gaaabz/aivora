import type { AuditRecord, AuditRecordInput } from "@aivora/contracts"
import { describe, expect, it } from "vitest"
import { type AuditLog, createAuditLog } from "../src/audit-log.ts"
import { createCapabilityRegistry } from "../src/capability-registry.ts"

/**
 * S4 d / T5: the append-only audit. Every case goes through the log's public surface
 * (`append`, `records`) and the sink seam; no assertion reaches into the log's storage.
 */

/** The `sha256` of "test", so a recorded digest looks like a real one. */
const DIGEST = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"

const TRANSITION: AuditRecordInput = {
  event: "capability.transition",
  id: "aivora.skill.press-kit",
  version: "1.0.0",
  from: "discovered",
  to: "verified",
  actor: "harness",
  reason: "artifact-verified",
  result: "accepted",
}

const TOOL_CALL: AuditRecordInput = {
  event: "tool.call",
  capabilityId: "aivora.tool.artifact.write",
  tool: "aivora.tool.artifact.write",
  argumentsDigest: DIGEST,
  durationMs: 12,
  result: "allowed",
  reason: "permitted",
}

/** One record of every event §7 requires, so the record set is pinned in one place. */
const SEVEN_EVENTS: readonly AuditRecordInput[] = [
  TRANSITION,
  {
    event: "capability.consent",
    id: "aivora.skill.press-kit",
    version: "1.0.0",
    permissions: { "fs.read": ["artifacts/launch"], "net.hosts": ["example.com"] },
    actor: "user",
  },
  {
    event: "session.start",
    agentId: "aivora.director.agency",
    adapter: "acp-scripted",
    sessionId: "session-1",
    grants: ["aivora.director.delegate"],
  },
  {
    event: "session.end",
    agentId: "aivora.director.agency",
    adapter: "acp-scripted",
    sessionId: "session-1",
    grants: ["aivora.director.delegate"],
    outcome: "killed",
  },
  TOOL_CALL,
  {
    event: "webview.navigate",
    profile: "aivora.worker.research",
    url: "https://example.com/launch",
  },
  {
    event: "secret.resolve",
    capabilityId: "aivora.tool.artifact.write",
    handle: "cms-token",
    outcome: "granted",
  },
]

function first(log: AuditLog): AuditRecord {
  const [head] = log.records()
  if (head === undefined) throw new Error("expected at least one audit record")
  return head
}

describe("the log holds the §7 record set, in append order", () => {
  it("appends one of every §7 event and returns them in the order they were appended", () => {
    const log = createAuditLog()

    for (const record of SEVEN_EVENTS) log.append(record)

    const records = log.records()
    expect(records.map((record) => record.event)).toEqual([
      "capability.transition",
      "capability.consent",
      "session.start",
      "session.end",
      "tool.call",
      "webview.navigate",
      "secret.resolve",
    ])
    expect(records.map((record) => record.seq)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(records[4]).toEqual({ ...TOOL_CALL, seq: 5, timestamp: expect.any(String) })
    // §7: every record is stamped, and the stamp is ISO 8601 UTC.
    for (const record of records)
      expect(record.timestamp).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
  })

  it("stamps each record from the clock it was given", () => {
    const log = createAuditLog({ now: () => Date.parse("2024-01-02T03:04:05.006Z") })

    log.append(TOOL_CALL)

    expect(first(log).timestamp).toBe("2024-01-02T03:04:05.006Z")
  })

  it("hands every appended record to the persistence seam, in order", () => {
    const sunk: AuditRecord[] = []
    const log = createAuditLog({ sink: { append: (record) => void sunk.push(record) } })

    for (const record of SEVEN_EVENTS) log.append(record)

    expect(sunk).toEqual(log.records())
    expect(sunk.map((record) => record.seq)).toEqual([1, 2, 3, 4, 5, 6, 7])
  })
})

describe("the log is append-only", () => {
  it("does not disturb the first record when a second one is appended", () => {
    const log = createAuditLog()
    const firstRecord = log.append(TRANSITION)
    const snapshot = structuredClone(firstRecord)

    log.append(TOOL_CALL)

    expect(log.records()).toHaveLength(2)
    expect(log.records()[0]).toEqual(snapshot)
    expect(log.records()[0]).toEqual({ ...TRANSITION, seq: 1, timestamp: firstRecord.timestamp })
  })

  it("hands out no API that could rewrite, remove or truncate a record", () => {
    const log = createAuditLog()

    for (const name of [
      "remove",
      "delete",
      "deleteRecord",
      "clear",
      "reset",
      "truncate",
      "rotate",
      "update",
      "replace",
      "splice",
      "pop",
      "shift",
      "set",
    ]) {
      expect(name in log).toBe(false)
    }
  })

  it("returns records a caller cannot rewrite", () => {
    const log = createAuditLog()
    log.append(TOOL_CALL)

    expect(Object.isFrozen(first(log))).toBe(true)
    expect(() => {
      const record = first(log) as { tool: string }
      record.tool = "aivora.tool.other"
    }).toThrow(TypeError)
    expect(first(log)).toEqual({ ...TOOL_CALL, seq: 1, timestamp: first(log).timestamp })
  })

  it("cannot be shortened by mutating the list it returns", () => {
    const log = createAuditLog()
    for (const record of SEVEN_EVENTS) log.append(record)

    const handed = log.records() as AuditRecord[]

    expect(() => {
      handed.length = 0
    }).toThrow(TypeError)
    expect(log.records()).toHaveLength(SEVEN_EVENTS.length)
  })

  it("keeps every record whole and in order as the log grows", () => {
    const log = createAuditLog()
    const head = log.append(TOOL_CALL)
    const snapshot = structuredClone(head)

    for (let index = 0; index < 49; index += 1) log.append(TOOL_CALL)

    const records = log.records()
    expect(records).toHaveLength(50)
    // Not truncated, and never reordered: re-reading twice answers the same growing log.
    expect(records[0]).toEqual(snapshot)
    expect(log.records()).toEqual(records)
    expect(records.map((record) => record.seq)).toEqual(
      Array.from({ length: 50 }, (_unused, index) => index + 1),
    )
  })
})

describe("the log refuses a record that would break its own promises", () => {
  it("refuses the arguments themselves, under any field name", () => {
    const log = createAuditLog()
    const withArguments = {
      ...TOOL_CALL,
      arguments: { note: "a-value-that-must-never-be-stored" },
    } as unknown as AuditRecordInput
    let thrown: Error | undefined

    try {
      log.append(withArguments)
    } catch (error) {
      thrown = error as Error
    }

    expect(thrown).toBeInstanceOf(TypeError)
    expect(thrown?.message).toContain("arguments")
    expect(thrown?.message).not.toContain("a-value-that-must-never-be-stored")
    // A refused record is not in the log either.
    expect(log.records()).toEqual([])
  })

  it("refuses a tool.call whose digest is not a 64-character lowercase hex digest", () => {
    const log = createAuditLog()

    expect(() =>
      log.append({ ...TOOL_CALL, argumentsDigest: "not-a-digest" } as AuditRecordInput),
    ).toThrow(/argumentsDigest/)
    expect(log.records()).toEqual([])
  })

  it("refuses an event that is not in §7", () => {
    const log = createAuditLog()
    const unknown = { ...TOOL_CALL, event: "tool.arguments" } as unknown as AuditRecordInput

    expect(() => log.append(unknown)).toThrow(/event/)
    expect(log.records()).toEqual([])
  })
})

describe("the refused transition a capability returns lands in the same log", () => {
  it("records the refused attempt with its reason and result", () => {
    const registry = createCapabilityRegistry()
    const registered = registry.register({
      id: "aivora.skill.press-kit",
      version: "1.0.0",
      kind: "skill",
      runtime: "none",
      entrypoint: "skills/press-kit/SKILL.md",
      permissions: {},
      integrity: { sha256: DIGEST, publisher: "aivora.publisher.test" },
      minHarnessVersion: "0.1.0",
      platforms: {
        "linux-x64": {
          artifact: "skills/press-kit/SKILL.md",
          integrity: { sha256: DIGEST, publisher: "aivora.publisher.test" },
        },
      },
      updates: { channel: "pinned", feedId: "aivora.feed.test" },
    })
    if (!registered.ok) throw new Error(registered.refusal.message)
    const log = createAuditLog()

    const refused = registry.transition("aivora.skill.press-kit", {
      to: "installed",
      actor: "user",
      reason: "user-installed",
    })
    if (refused.ok || refused.transition === undefined) {
      throw new Error("expected the registry to refuse reaching installed from discovered")
    }
    log.append({ event: "capability.transition", ...refused.transition })

    expect(first(log)).toMatchObject({
      event: "capability.transition",
      id: "aivora.skill.press-kit",
      from: "discovered",
      to: "installed",
      actor: "user",
      reason: "illegal_transition",
      result: "refused",
    })
  })
})
