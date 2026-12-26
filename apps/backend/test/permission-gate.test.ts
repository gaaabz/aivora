import { createHash } from "node:crypto"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type {
  CapabilityPermissions,
  PermissionDeniedBody,
  PermissionRefusal,
  ToolCallGrant,
  ToolCallRequest,
  ToolCallTarget,
} from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { type AuditLog, createAuditLog } from "../src/audit-log.ts"
import { createCapabilityRegistry } from "../src/capability-registry.ts"
import { runToolCall, type ToolCallOutcome } from "../src/permission-gate.ts"

/**
 * S4 c / T4: the permission check on the harness side of every tool call. Every case goes
 * through `runToolCall` — the one public entry — and asserts what a caller can observe: the
 * refusal it gets back, whether the dispatch ran, what ended up on disk, and what the audit
 * holds. No assertion reaches into the gate's decision helpers.
 */

/** The `sha256` of "test", so a registered manifest looks like a real one. */
const DIGEST = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"

const CAPABILITY = "aivora.tool.artifact.write"
const TOOL = "aivora.tool.artifact.write"

/** A §1.1 tool manifest holding exactly the permissions a case grants it. */
function manifest(permissions: CapabilityPermissions): Record<string, unknown> {
  const integrity = { sha256: DIGEST, publisher: "aivora.publisher.test" }
  return {
    id: CAPABILITY,
    version: "1.0.0",
    kind: "tool",
    runtime: "node",
    entrypoint: "tools/artifact-write.js",
    permissions,
    integrity,
    minHarnessVersion: "0.1.0",
    platforms: { "linux-x64": { artifact: "tools/artifact-write.js", integrity } },
    updates: { channel: "pinned", feedId: "aivora.feed.test" },
  }
}

/** A grant for the registered capability, declaring exactly the tool ids it may call. */
function grantOf(
  permissions: CapabilityPermissions,
  tools: readonly string[] = [TOOL],
): ToolCallGrant {
  const registered = createCapabilityRegistry().register(manifest(permissions))
  if (!registered.ok) throw new Error(registered.refusal.message)
  return { capability: registered.capability, tools }
}

let root: string
let audit: AuditLog

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "aivora-permission-gate-"))
  audit = createAuditLog()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** Records every call that reached it, so "nothing ran" is an assertion and not a promise. */
function spyDispatch<T>(answer: T): {
  readonly calls: ToolCallRequest[]
  readonly run: (call: ToolCallRequest) => T
} {
  const calls: ToolCallRequest[] = []
  return {
    calls,
    run: (call) => {
      calls.push(call)
      return answer
    },
  }
}

function expectAllowed<T>(outcome: ToolCallOutcome<T>): T {
  if (!outcome.ok) throw new Error(`expected an allowed call, got: ${outcome.refusal.message}`)
  return outcome.result
}

function expectDenied<T>(outcome: ToolCallOutcome<T>): PermissionRefusal {
  if (outcome.ok) throw new Error("expected a refused call")
  return outcome.refusal
}

/** The digest a `tool.call` record carries. */
function digestOf(records: readonly unknown[], index = 0): string | undefined {
  const record = records[index]
  if (typeof record !== "object" || record === null) return undefined
  const { event, argumentsDigest } = record as { event?: unknown; argumentsDigest?: unknown }
  return event === "tool.call" && typeof argumentsDigest === "string" ? argumentsDigest : undefined
}

describe("an allowed call proceeds and is recorded", () => {
  it("runs the dispatch once and audits the call with its digest and duration", async () => {
    const grant = grantOf({ "fs.write": ["artifacts/launch"], "net.hosts": ["example.com"] })
    const call: ToolCallRequest = {
      tool: TOOL,
      arguments: { path: "artifacts/launch/note.md" },
      targets: [
        { permission: "fs.write", path: "artifacts/launch/note.md" },
        { permission: "net.hosts", host: "example.com" },
      ],
    }
    const dispatch = spyDispatch({ written: "artifacts/launch/note.md" })
    let clock = 4_000

    const outcome = await runToolCall({
      audit,
      grant,
      call,
      now: () => (clock += 7),
      dispatch: dispatch.run,
    })

    expect(expectAllowed(outcome)).toEqual({ written: "artifacts/launch/note.md" })
    expect(dispatch.calls).toEqual([call])
    expect(audit.records()).toHaveLength(1)
    expect(audit.records()[0]).toMatchObject({
      seq: 1,
      event: "tool.call",
      capabilityId: CAPABILITY,
      tool: TOOL,
      durationMs: 7,
      result: "allowed",
      reason: "permitted",
    })
    expect(digestOf(audit.records())).toMatch(/^[0-9a-f]{64}$/)
  })

  it("allows a call that touches nothing when the capability declares no permissions", async () => {
    const grant = grantOf({})
    const call: ToolCallRequest = { tool: TOOL, arguments: { dryRun: true } }

    const outcome = await runToolCall({ audit, grant, call, dispatch: () => "done" })

    expect(expectAllowed(outcome)).toBe("done")
    expect(audit.records()).toHaveLength(1)
  })
})

interface RefusalCase {
  readonly name: string
  /** What the capability holds: enough for its own work, never for this target. */
  readonly permissions: CapabilityPermissions
  /** The target the case refuses. */
  readonly target: ToolCallTarget
  readonly missing: PermissionDeniedBody["error"]["missing"]
  /** What the capability would have to hold for an equivalent target to be allowed. */
  readonly granting: CapabilityPermissions
  /** That equivalent target: inside the grant, and the same kind as the refused one. */
  readonly grantedTarget: ToolCallTarget
}

const refusals: readonly RefusalCase[] = [
  {
    name: "a write path the manifest does not grant",
    permissions: { "fs.write": ["artifacts/launch"] },
    target: { permission: "fs.write", path: "artifacts/private/launch.md" },
    missing: "fs.write",
    granting: { "fs.write": ["artifacts"] },
    grantedTarget: { permission: "fs.write", path: "artifacts/launch/note.md" },
  },
  {
    name: "a write path granted only for reading",
    permissions: { "fs.read": ["artifacts"] },
    target: { permission: "fs.write", path: "artifacts/launch/note.md" },
    missing: "fs.write",
    granting: { "fs.write": ["artifacts"] },
    grantedTarget: { permission: "fs.write", path: "artifacts/launch/note.md" },
  },
  {
    name: "a read path the manifest does not grant",
    permissions: { "fs.read": ["artifacts/launch"] },
    target: { permission: "fs.read", path: "artifacts/private/launch.md" },
    missing: "fs.read",
    granting: { "fs.read": ["artifacts"] },
    grantedTarget: { permission: "fs.read", path: "artifacts/private/launch.md" },
  },
  {
    name: "a read of an absolute path, which no grant reaches",
    permissions: { "fs.read": ["artifacts/launch"] },
    target: { permission: "fs.read", path: "/etc/passwd" },
    missing: "fs.read",
    granting: { "fs.read": ["artifacts"] },
    grantedTarget: { permission: "fs.read", path: "artifacts/launch/note.md" },
  },
  {
    name: "a read that climbs out of its granted directory",
    permissions: { "fs.read": ["artifacts/launch"] },
    target: { permission: "fs.read", path: "artifacts/launch/../../private/launch.md" },
    missing: "fs.read",
    granting: { "fs.read": ["artifacts"] },
    grantedTarget: { permission: "fs.read", path: "artifacts/launch/note.md" },
  },
  {
    name: "a host the manifest does not grant",
    permissions: { "net.hosts": ["example.com"] },
    target: { permission: "net.hosts", host: "evil.example.net" },
    missing: "net.hosts",
    granting: { "net.hosts": ["example.com"] },
    grantedTarget: { permission: "net.hosts", host: "example.com" },
  },
  {
    name: "a secret handle the manifest does not grant",
    permissions: { secrets: ["cms-token"] },
    target: { permission: "secrets", handle: "billing-token" },
    missing: "secrets",
    granting: { secrets: ["billing-token"] },
    grantedTarget: { permission: "secrets", handle: "billing-token" },
  },
  {
    name: "a process spawn the manifest does not grant",
    permissions: {},
    target: { permission: "process.spawn" },
    missing: "process.spawn",
    granting: { "process.spawn": true },
    grantedTarget: { permission: "process.spawn" },
  },
  {
    name: "a surface the manifest does not grant",
    permissions: {},
    target: { permission: "ui" },
    missing: "ui",
    granting: { ui: true },
    grantedTarget: { permission: "ui" },
  },
]

describe("a call outside the granted set is refused before anything runs", () => {
  it.each(refusals)("refuses $name with 403 permission_denied", async (input) => {
    const grant = grantOf(input.permissions)
    const dispatch = spyDispatch("ran")

    const outcome = await runToolCall({
      audit,
      grant,
      call: { tool: TOOL, arguments: { note: "marker" }, targets: [input.target] },
      dispatch: dispatch.run,
    })

    const refusal = expectDenied(outcome)
    expect(refusal.code).toBe("permission_denied")
    expect(refusal.status).toBe(403)
    expect(refusal.field).toBe("targets.0")
    expect(refusal.body).toEqual({
      error: { code: "permission_denied", tool: TOOL, missing: input.missing },
    })
    // The refusal is what a transport would send, verbatim: §4 c's three fields, nothing else.
    expect(JSON.parse(JSON.stringify(refusal.body))).toEqual({
      error: { code: "permission_denied", tool: TOOL, missing: input.missing },
    })
    expect(refusal.message).toContain(input.missing)
    // Nothing ran.
    expect(dispatch.calls).toEqual([])
  })

  it.each(refusals)("audits $name as denied, with its reason", async (input) => {
    const grant = grantOf(input.permissions)

    await runToolCall({
      audit,
      grant,
      call: { tool: TOOL, arguments: { note: "marker" }, targets: [input.target] },
      dispatch: () => "ran",
    })

    expect(audit.records()).toHaveLength(1)
    expect(audit.records()[0]).toMatchObject({
      event: "tool.call",
      capabilityId: CAPABILITY,
      tool: TOOL,
      result: "denied",
      reason: input.missing,
      durationMs: 0,
    })
    expect(digestOf(audit.records())).toMatch(/^[0-9a-f]{64}$/)
  })

  it.each(refusals)("allows $name once the manifest grants that target", async (input) => {
    const grant = grantOf(input.granting)
    const dispatch = spyDispatch("ran")

    const outcome = await runToolCall({
      audit,
      grant,
      call: { tool: TOOL, arguments: {}, targets: [input.grantedTarget] },
      dispatch: dispatch.run,
    })

    expect(expectAllowed(outcome)).toBe("ran")
    expect(dispatch.calls).toHaveLength(1)
    expect(audit.records()[0]).toMatchObject({ result: "allowed", reason: "permitted" })
  })

  it("refuses a tool the capability does not declare, whatever its permissions", async () => {
    const grant = grantOf({ "fs.write": ["artifacts/launch"] }, ["aivora.tool.other"])
    const dispatch = spyDispatch("ran")

    const outcome = await runToolCall({
      audit,
      grant,
      call: {
        tool: TOOL,
        arguments: {},
        targets: [{ permission: "fs.write", path: "artifacts/launch/a.md" }],
      },
      dispatch: dispatch.run,
    })

    const refusal = expectDenied(outcome)
    expect(refusal.status).toBe(403)
    expect(refusal.field).toBe("tool")
    expect(refusal.body).toEqual({
      error: { code: "permission_denied", tool: TOOL, missing: "tools" },
    })
    expect(dispatch.calls).toEqual([])
    expect(audit.records()[0]).toMatchObject({ result: "denied", reason: "tools" })
  })

  it("refuses a capability that declares no tool at all", async () => {
    const grant = grantOf({}, [])

    const refusal = expectDenied(
      await runToolCall({
        audit,
        grant,
        call: { tool: TOOL, arguments: {} },
        dispatch: () => "ran",
      }),
    )

    expect(refusal.body.error.missing).toBe("tools")
  })

  it("reports the first ungranted target, deterministically", async () => {
    const grant = grantOf({ "fs.read": ["artifacts/launch"] })
    const call: ToolCallRequest = {
      tool: TOOL,
      arguments: {},
      targets: [
        { permission: "net.hosts", host: "example.com" },
        { permission: "fs.read", path: "artifacts/private/x.md" },
      ],
    }

    const refusal = expectDenied(await runToolCall({ audit, grant, call, dispatch: () => "ran" }))

    expect(refusal.field).toBe("targets.0")
    expect(refusal.body.error.missing).toBe("net.hosts")
  })

  it("changes no file on disk", async () => {
    const grant = grantOf({ "fs.write": ["artifacts/launch"] })
    const dispatch = spyDispatch("ran")

    const outcome = await runToolCall({
      audit,
      grant,
      call: {
        tool: TOOL,
        arguments: { path: "notes/private.md" },
        targets: [{ permission: "fs.write", path: "notes/private.md" }],
      },
      dispatch: async () => {
        dispatch.run({ tool: TOOL, arguments: {} })
        await writeFile(path.join(root, "notes-private.md"), "should never exist")
        return "written"
      },
    })

    expect(outcome.ok).toBe(false)
    expect(dispatch.calls).toEqual([])
    await expect(readdir(root)).resolves.toEqual([])
  })
})

describe("the refusal is legible and leaks nothing", () => {
  it("names the tool and the missing permission without echoing the arguments", async () => {
    const grant = grantOf({ "fs.write": ["artifacts/launch"] })
    const marker = "MARKER-9f2c1a-must-not-be-echoed"

    const refusal = expectDenied(
      await runToolCall({
        audit,
        grant,
        call: {
          tool: TOOL,
          arguments: { secretNote: marker, nested: { deeper: marker } },
          targets: [{ permission: "fs.write", path: "artifacts/private/x.md" }],
        },
        dispatch: () => "ran",
      }),
    )

    expect(JSON.stringify(refusal)).not.toContain(marker)
    expect(JSON.stringify(refusal.body)).not.toContain(marker)
    expect(JSON.stringify(audit.records())).not.toContain(marker)
    // §7: the arguments themselves are never a field of any record.
    expect(Object.keys(audit.records()[0] ?? {})).not.toContain("arguments")
  })
})

describe("the audit holds the digest of the arguments and never the arguments", () => {
  /** An independent key-sorted serializer, so the digest is not the implementation's own answer. */
  function independentCanonical(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value)
    if (Array.isArray(value)) return `[${value.map(independentCanonical).join(",")}]`
    const entries = Object.entries(value as Record<string, unknown>).sort((left, right) =>
      left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0,
    )
    const written = entries.map(
      ([key, entry]) => `${JSON.stringify(key)}:${independentCanonical(entry)}`,
    )
    return `{${written.join(",")}}`
  }

  it("matches an independently computed sha256 of the canonical JSON", async () => {
    const grant = grantOf({})
    const marker = "MARKER-3d7b55-unique-argument"
    const call: ToolCallRequest = {
      tool: TOOL,
      arguments: { zulu: [1, { note: marker }], alpha: marker },
    }

    await runToolCall({ audit, grant, call, dispatch: () => "ran" })

    const expected = createHash("sha256")
      .update(independentCanonical({ alpha: marker, zulu: [1, { note: marker }] }), "utf8")
      .digest("hex")
    expect(digestOf(audit.records())).toBe(expected)
    // S7 A3: the marker appears nowhere in what the query surface returns.
    expect(JSON.stringify(audit.records())).not.toContain(marker)
    expect(JSON.stringify(audit.records())).toContain(expected)
  })

  it("gives same-arguments calls the same digest and different arguments a different one", async () => {
    const grant = grantOf({})

    await runToolCall({
      audit,
      grant,
      call: { tool: TOOL, arguments: { a: 1, b: 2 } },
      dispatch: () => "ran",
    })
    await runToolCall({
      audit,
      grant,
      call: { tool: TOOL, arguments: { b: 2, a: 1 } },
      dispatch: () => "ran",
    })
    await runToolCall({
      audit,
      grant,
      call: { tool: TOOL, arguments: { a: 1, b: 3 } },
      dispatch: () => "ran",
    })

    const digests = audit.records().map((record) => digestOf([record]))
    expect(digests[0]).toBe(digests[1])
    expect(digests[0]).not.toBe(digests[2])
  })
})

describe("a dispatch that fails is recorded as failed", () => {
  it("audits the failure and lets the error out", async () => {
    const grant = grantOf({})

    await expect(
      runToolCall({
        audit,
        grant,
        call: { tool: TOOL, arguments: {} },
        dispatch: () => {
          throw new Error("tool exploded")
        },
      }),
    ).rejects.toThrow("tool exploded")

    expect(audit.records()[0]).toMatchObject({
      event: "tool.call",
      result: "failed",
      reason: "dispatch-failed",
    })
  })
})

describe("the gate refuses a target that names no contract permission", () => {
  it("never reaches the dispatch and records nothing", async () => {
    const grant = grantOf({ "fs.read": ["artifacts"] })
    const dispatch = spyDispatch("ran")
    const call = {
      tool: TOOL,
      arguments: {},
      targets: [{ permission: "fs.execute", path: "artifacts/a.md" }],
    } as unknown as ToolCallRequest

    await expect(runToolCall({ audit, grant, call, dispatch: dispatch.run })).rejects.toThrow(
      /targets\.0/,
    )
    expect(dispatch.calls).toEqual([])
    expect(audit.records()).toEqual([])
  })
})
