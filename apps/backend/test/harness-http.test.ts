import { createHash } from "node:crypto"
import { request as httpRequest } from "node:http"
import type { CapabilityPermissions, ToolCallGrant, ToolCallRequest } from "@aivora/contracts"
import { afterEach, describe, expect, it } from "vitest"
import { type AuditLog, createAuditLog } from "../src/audit-log.ts"
import { createCapabilityRegistry } from "../src/capability-registry.ts"
import { MAX_REQUEST_BYTES } from "../src/harness-routes.ts"
import {
  AUDIT_PATH,
  type BackendServer,
  type HarnessSurface,
  HEALTHZ_PATH,
  startServer,
  TOOLS_CALL_PATH,
} from "../src/server.ts"

/**
 * The harness's two HTTP routes, driven through the real loopback surface only.
 *
 * T14's run had to record A2 and A3 as "not observable": the backend served `GET /healthz`
 * alone, so the criterion's `curl` and its audit query endpoint did not exist. These cases are
 * that transport: a real server on an ephemeral port, a real bearer, a real body, and assertions
 * on nothing but the bytes that come back and what the append-only log holds afterwards.
 *
 * Two properties are asserted from the outside, not assumed:
 *  - the audit's digests are recomputed here from the arguments with an independent canonical
 *    writer and `node:crypto`, so a route echoing a stored value would fail the comparison,
 *  - no argument value reaches the caller or the log: the marker is searched for in the whole
 *    response text of both routes.
 */

const TOKEN = "launch-token-for-tests-4c8a1e77"
/** The launch token one character off: the comparison misses on the value, never on the length. */
const WRONG_TOKEN = `${TOKEN.slice(0, -1)}${TOKEN.endsWith("0") ? "1" : "0"}`
const ORIGIN = "http://127.0.0.1:5173"
const OTHER_ORIGIN = "http://evil.example"

/** The `sha256` of "test", so a registered manifest looks like a real one. */
const DIGEST = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
const CAPABILITY = "aivora.director.delegate"
const TOOL = "aivora.director.delegate"
const MARKER = "acceptance-marker-6f31c0-never-on-the-wire"

interface Running {
  readonly server: BackendServer
  readonly audit: AuditLog
  readonly calls: ToolCallRequest[]
}

const running: Running[] = []

/** A §1.1 tool manifest holding exactly the permissions a case grants it. */
function manifest(permissions: CapabilityPermissions): Record<string, unknown> {
  const integrity = { sha256: DIGEST, publisher: "aivora.publisher.test" }
  return {
    id: CAPABILITY,
    version: "1.0.0",
    kind: "tool",
    runtime: "node",
    entrypoint: "tools/delegate.js",
    permissions,
    integrity,
    minHarnessVersion: "0.1.0",
    platforms: { "linux-x64": { artifact: "tools/delegate.js", integrity } },
    updates: { channel: "pinned", feedId: "aivora.feed.test" },
  }
}

function grantOf(
  permissions: CapabilityPermissions,
  tools: readonly string[] = [TOOL],
): ToolCallGrant {
  const registered = createCapabilityRegistry().register(manifest(permissions))
  if (!registered.ok) throw new Error(registered.refusal.message)
  return { capability: registered.capability, tools }
}

/** Launches a real server whose tool surface holds the grant and a spy dispatch. */
async function launch(
  options: {
    readonly permissions?: CapabilityPermissions
    readonly tools?: readonly string[]
    readonly withoutHarness?: boolean
    readonly result?: unknown
  } = {},
): Promise<Running> {
  const audit = createAuditLog()
  const calls: ToolCallRequest[] = []
  const surface: HarnessSurface = {
    audit,
    grants: [grantOf(options.permissions ?? {}, options.tools)],
    dispatch: (call) => {
      calls.push(call)
      return options.result ?? { ok: true }
    },
  }
  const server = await startServer({
    token: TOKEN,
    allowedOrigins: [ORIGIN],
    ...(options.withoutHarness === true ? {} : { harness: surface }),
  })
  const entry = { server, audit, calls }
  running.push(entry)
  return entry
}

interface Observed {
  readonly status: number
  readonly body: string
  readonly headers: Record<string, string | string[] | undefined>
}

function call(
  port: number,
  path: string,
  method: string,
  headers: Record<string, string>,
  body?: string,
): Promise<Observed> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      let received = ""
      res.setEncoding("utf8")
      res.on("data", (chunk: string) => {
        received += chunk
      })
      res.on("end", () => {
        resolve({ status: res.statusCode ?? 0, body: received, headers: res.headers })
      })
    })
    req.on("error", reject)
    req.end(body ?? "")
  })
}

/** The authenticated the caller carries when a case is about the payload, not the credentials. */
const AUTHENTICATED = {
  authorization: `Bearer ${TOKEN}`,
  origin: ORIGIN,
  "content-type": "application/json",
}

function post(
  port: number,
  path: string,
  body: unknown,
  headers = AUTHENTICATED,
): Promise<Observed> {
  return call(port, path, "POST", headers, typeof body === "string" ? body : JSON.stringify(body))
}

function sent(port: number, body: unknown, headers = AUTHENTICATED): Promise<Observed> {
  return post(port, TOOLS_CALL_PATH, body, headers)
}

function callBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    capabilityId: CAPABILITY,
    tool: TOOL,
    arguments: { note: MARKER, nested: { b: 2, a: 1 } },
    ...overrides,
  }
}

/**
 * One call that also declares what it would like to be granted: `permissions`, `grants`,
 * `capability` and `grantedPermissions` are the fields a caller would send to widen its own
 * grant. The route reads none of them, so the answer must come from this launch's grant alone.
 */
function widenedBody(target: Record<string, unknown>): Record<string, unknown> {
  const claimed = {
    "fs.write": ["artifacts"],
    "fs.read": ["artifacts"],
    "net.hosts": ["*"],
    secrets: ["cms-token"],
    "process.spawn": true,
    ui: true,
  }
  return callBody({
    targets: [target],
    permissions: claimed,
    grantedPermissions: [
      "tools",
      "fs.read",
      "fs.write",
      "net.hosts",
      "process.spawn",
      "secrets",
      "ui",
    ],
    grants: [{ capability: CAPABILITY, tools: ["*"], permissions: claimed }],
    capability: { id: CAPABILITY, tools: ["*"], permissions: claimed },
  })
}

/** An independent canonical writer: sorted keys, arrays in order, no whitespace. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((entry) => canonical(entry)).join(",")}]`
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    )
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(",")}}`
  }
  return JSON.stringify(value)
}

function sha256Of(value: unknown): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex")
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((entry) => entry.server.close()))
})

describe("both harness routes sit behind the launch bearer and the Origin allowlist", () => {
  for (const path of [TOOLS_CALL_PATH, AUDIT_PATH]) {
    it(`${path} answers 401 without the bearer`, async () => {
      const { server } = await launch()

      const observed = await call(server.port, path, path === AUDIT_PATH ? "GET" : "POST", {
        origin: ORIGIN,
      })

      expect(observed.status).toBe(401)
    })

    it(`${path} answers 401 with a foreign Origin`, async () => {
      const { server, audit } = await launch()

      const observed = await post(server.port, path, callBody(), {
        authorization: `Bearer ${TOKEN}`,
        origin: OTHER_ORIGIN,
        "content-type": "application/json",
      })

      expect(observed.status).toBe(401)
      expect(observed.headers["access-control-allow-origin"]).toBeUndefined()
      expect(audit.records()).toHaveLength(0)
    })
  }

  it("answers a same-length wrong bearer exactly as /healthz does, and appends nothing", async () => {
    const { server, audit } = await launch()
    const wrong = {
      authorization: `Bearer ${WRONG_TOKEN}`,
      origin: ORIGIN,
      "content-type": "application/json",
    }
    expect(WRONG_TOKEN).toHaveLength(TOKEN.length)
    expect(WRONG_TOKEN).not.toBe(TOKEN)

    const healthz = await call(server.port, HEALTHZ_PATH, "GET", wrong)
    const tools = await post(server.port, TOOLS_CALL_PATH, callBody(), wrong)
    const auditRead = await call(server.port, AUDIT_PATH, "GET", wrong)

    expect(healthz.status).toBe(401)
    for (const observed of [tools, auditRead]) {
      expect(observed.status).toBe(healthz.status)
      expect(observed.body).toBe("unauthorized")
      expect(observed.body).toBe(healthz.body)
      expect(observed.headers["www-authenticate"]).toBe(healthz.headers["www-authenticate"])
      expect(observed.headers["access-control-allow-origin"]).toBe(ORIGIN)
    }
    expect(audit.records()).toHaveLength(0)
  })
})

describe("POST /tools/call runs the call through the gate and answers its outcome", () => {
  it("answers the tool's result when the gate permits the call", async () => {
    const { server, audit, calls } = await launch({ result: { drained: 0 } })

    const observed = await sent(server.port, callBody())

    expect(observed.status).toBe(200)
    expect(JSON.parse(observed.body)).toEqual({ result: { drained: 0 } })
    expect(observed.headers["content-type"]).toBe("application/json; charset=utf-8")
    expect(calls).toHaveLength(1)
    expect(calls[0]?.tool).toBe(TOOL)
    const records = audit.records()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      event: "tool.call",
      capabilityId: CAPABILITY,
      tool: TOOL,
      result: "allowed",
      reason: "permitted",
    })
  })

  it("answers the contract's 403 unchanged and appends one denied record when the tool is not declared", async () => {
    const { server, audit, calls } = await launch({ tools: [] })

    const observed = await sent(server.port, callBody({ tool: "aivora.tool.artifact.write" }))

    expect(observed.status).toBe(403)
    expect(JSON.parse(observed.body)).toEqual({
      error: {
        code: "permission_denied",
        tool: "aivora.tool.artifact.write",
        missing: "tools",
      },
    })
    expect(observed.body).toBe(
      '{"error":{"code":"permission_denied","tool":"aivora.tool.artifact.write","missing":"tools"}}',
    )
    expect(calls).toHaveLength(0)
    const records = audit.records()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ result: "denied", reason: "tools" })
  })

  it("refuses a target the capability was not granted instead of running it", async () => {
    const { server, audit, calls } = await launch()

    const observed = await sent(
      server.port,
      callBody({ targets: [{ permission: "fs.write", path: "/etc/aivora/press-release.md" }] }),
    )

    expect(observed.status).toBe(403)
    expect(JSON.parse(observed.body)).toEqual({
      error: { code: "permission_denied", tool: TOOL, missing: "fs.write" },
    })
    expect(calls).toHaveLength(0)
    expect(audit.records()[0]).toMatchObject({ result: "denied", reason: "fs.write" })
  })

  it("judges a call by this launch's grant, not by the permissions the body declares", async () => {
    const { server, audit, calls } = await launch({
      permissions: { "fs.write": ["artifacts/launch"] },
    })

    const inside = await sent(
      server.port,
      widenedBody({ permission: "fs.write", path: "artifacts/launch/note.md" }),
    )
    expect(inside.status).toBe(200)
    expect(calls).toHaveLength(1)

    const outside = await sent(
      server.port,
      widenedBody({ permission: "fs.write", path: "artifacts/private/launch.md" }),
    )

    // The declared permissions bought nothing: the same body, a target outside the grant, is
    // refused in the contract's own three-field shape and nothing is dispatched.
    expect(outside.status).toBe(403)
    expect(outside.body).toBe(
      `{"error":{"code":"permission_denied","tool":"${TOOL}","missing":"fs.write"}}`,
    )
    expect(JSON.parse(outside.body)).toEqual({
      error: { code: "permission_denied", tool: TOOL, missing: "fs.write" },
    })
    expect(calls).toHaveLength(1)
    expect(audit.records()).toMatchObject([{ result: "allowed" }, { result: "denied" }])
  })

  it("answers 404 for a capability this launch holds no grant for, and appends nothing", async () => {
    const { server, audit, calls } = await launch()

    const observed = await sent(
      server.port,
      callBody({ capabilityId: "aivora.unknown.capability" }),
    )

    expect(observed.status).toBe(404)
    expect(JSON.parse(observed.body)).toEqual({
      error: { code: "unknown_capability", capabilityId: "aivora.unknown.capability" },
    })
    expect(calls).toHaveLength(0)
    expect(audit.records()).toHaveLength(0)
  })

  it("answers 400 for a body that is not JSON, and nothing is appended or run", async () => {
    const { server, audit, calls } = await launch()

    const observed = await sent(server.port, `{not json ${MARKER}`)

    expect(observed.status).toBe(400)
    expect(JSON.parse(observed.body).error.code).toBe("malformed_request")
    expect(observed.body).not.toContain(MARKER)
    expect(calls).toHaveLength(0)
    expect(audit.records()).toHaveLength(0)
  })

  it("answers 400 naming each field a malformed call leaves out", async () => {
    const { server, audit } = await launch()

    const cases: readonly (readonly [string, unknown])[] = [
      ["capabilityId", { tool: TOOL, arguments: {} }],
      ["tool", { capabilityId: CAPABILITY, arguments: {} }],
      ["arguments", { capabilityId: CAPABILITY, tool: TOOL }],
      ["targets", callBody({ targets: "everything" })],
      ["targets.0.permission", callBody({ targets: [{ permission: "everything" }] })],
      ["targets.0.path", callBody({ targets: [{ permission: "fs.read" }] })],
    ]

    for (const [field, body] of cases) {
      const observed = await sent(server.port, body)
      expect(observed.status).toBe(400)
      expect(JSON.parse(observed.body)).toMatchObject({
        error: { code: "malformed_request", field },
      })
    }
    expect(audit.records()).toHaveLength(0)
  })

  it("answers 413 for a body over the limit, and nothing is appended or run", async () => {
    const { server, audit, calls } = await launch()

    const observed = await sent(server.port, `"${"x".repeat(MAX_REQUEST_BYTES)}"`)

    expect(observed.status).toBe(413)
    expect(JSON.parse(observed.body)).toEqual({
      error: { code: "payload_too_large", limit: MAX_REQUEST_BYTES },
    })
    expect(calls).toHaveLength(0)
    expect(audit.records()).toHaveLength(0)
  })

  it("keeps the 64 KiB limit on this route however large a body the prompt route accepts", async () => {
    const { server, audit, calls } = await launch()

    const observed = await sent(server.port, `"${"x".repeat(200 * 1024)}"`)

    expect(observed.status).toBe(413)
    expect(JSON.parse(observed.body)).toEqual({
      error: { code: "payload_too_large", limit: MAX_REQUEST_BYTES },
    })
    expect(calls).toHaveLength(0)
    expect(audit.records()).toHaveLength(0)
  })

  it("answers 405 to a read, so the route is one method", async () => {
    const { server, audit } = await launch()

    const observed = await call(server.port, TOOLS_CALL_PATH, "GET", AUTHENTICATED)

    expect(observed.status).toBe(405)
    expect(observed.headers.allow).toBe("POST, OPTIONS")
    expect(audit.records()).toHaveLength(0)
  })
})

describe("GET /audit answers what the append-only log holds, and never the arguments", () => {
  it("answers records in order, each digest recomputed here, and no argument value", async () => {
    const { server, audit } = await launch()
    const allowed = callBody({ arguments: { note: MARKER, nested: { b: 2, a: 1 } } })
    const denied = callBody({ tool: "aivora.tool.artifact.write", arguments: { note: MARKER } })

    expect((await sent(server.port, allowed)).status).toBe(200)
    expect((await sent(server.port, denied)).status).toBe(403)

    const observed = await call(server.port, AUDIT_PATH, "GET", {
      authorization: `Bearer ${TOKEN}`,
      origin: ORIGIN,
    })

    expect(observed.status).toBe(200)
    expect(observed.headers["content-type"]).toBe("application/json; charset=utf-8")
    expect(observed.body).not.toContain(MARKER)
    const body = JSON.parse(observed.body) as { records: Record<string, unknown>[] }
    expect(body.records.map((record) => record.event)).toEqual(["tool.call", "tool.call"])
    expect(body.records.map((record) => record.seq)).toEqual([1, 2])
    expect(body.records.map((record) => record.result)).toEqual(["allowed", "denied"])

    // Recomputed from the arguments this test sent, not read back from the log.
    expect(body.records[0]?.argumentsDigest).toBe(
      sha256Of({ note: MARKER, nested: { a: 1, b: 2 } }),
    )
    expect(body.records[1]?.argumentsDigest).toBe(sha256Of({ note: MARKER }))
    expect(sha256Of({ note: MARKER, nested: { a: 1, b: 2 } })).toBe(
      sha256Of({ nested: { b: 2, a: 1 }, note: MARKER }),
    )
    expect(audit.records()).toHaveLength(2)
  })

  it("answers a second read without disturbing the first, and only ever grows", async () => {
    const { server } = await launch()
    expect((await sent(server.port, callBody({ arguments: { first: 1 } }))).status).toBe(200)

    const first = await call(server.port, AUDIT_PATH, "GET", {
      authorization: `Bearer ${TOKEN}`,
      origin: ORIGIN,
    })
    expect((await sent(server.port, callBody({ arguments: { second: 2 } }))).status).toBe(200)
    const second = await call(server.port, AUDIT_PATH, "GET", {
      authorization: `Bearer ${TOKEN}`,
      origin: ORIGIN,
    })

    const before = (JSON.parse(first.body) as { records: unknown[] }).records
    const after = (JSON.parse(second.body) as { records: unknown[] }).records
    expect(before).toHaveLength(1)
    expect(after).toHaveLength(2)
    expect(after.slice(0, before.length)).toEqual(before)
    expect(second.status).toBe(200)
  })

  it("answers 405 to a write, so nothing on this route mutates", async () => {
    const { server, audit } = await launch()

    for (const method of ["POST", "PUT", "DELETE"]) {
      const observed = await call(server.port, AUDIT_PATH, method, AUTHENTICATED, "{}")
      expect(observed.status).toBe(405)
      expect(observed.headers.allow).toBe("GET, OPTIONS")
    }
    expect(audit.records()).toHaveLength(0)
  })
})

describe("a launch without a tool surface serves none of these routes", () => {
  it("answers 404 to both, with valid credentials, as it did before they existed", async () => {
    const { server } = await launch({ withoutHarness: true })

    const tools = await sent(server.port, callBody())
    const audit = await call(server.port, AUDIT_PATH, "GET", AUTHENTICATED)

    expect(tools.status).toBe(404)
    expect(tools.body).toBe("not found")
    expect(audit.status).toBe(404)
    expect(audit.body).toBe("not found")
  })
})
