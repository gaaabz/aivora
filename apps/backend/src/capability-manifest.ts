import type {
  AgentContextPermission,
  CapabilityIntegrity,
  CapabilityKind,
  CapabilityManifest,
  CapabilityPermissions,
  CapabilityPlatform,
  CapabilityRefusal,
  CapabilityRuntime,
  CapabilityUpdates,
  UpdateChannel,
} from "@aivora/contracts"

/**
 * §1.1 manifest reading for the capability registry (S4 a / T2).
 *
 * The input is `unknown` on purpose: a manifest arrives as parsed JSON, and a validator that
 * accepts a typed value would only prove the caller's types. Nothing is coerced — a field that
 * is not what §1.1 says it is refuses the whole manifest — and every refusal names the dotted
 * path of the offending field while echoing **no** manifest value, so a refusal can be shown or
 * stored without leaking a digest, a path or a secret handle name.
 *
 * The result is a freshly built manifest: no object or array of the caller's survives into it,
 * which is what lets the registry freeze what it stores.
 */

const KINDS = ["skill", "tool", "hook", "mcp"] as const satisfies readonly CapabilityKind[]

/** §1: the runtime each kind may declare. A skill is data and runs nothing. */
const RUNTIMES_BY_KIND: Readonly<Record<CapabilityKind, readonly CapabilityRuntime[]>> = {
  skill: ["none"],
  tool: ["node", "binary", "http"],
  hook: ["node", "binary"],
  mcp: ["stdio", "http"],
}

const CHANNELS = ["stable", "beta", "pinned"] as const satisfies readonly UpdateChannel[]

/** §1.2: the four permission fields that are lists, and the two that are flags. */
const LIST_PERMISSIONS = ["fs.read", "fs.write", "net.hosts", "secrets"] as const
const FLAG_PERMISSIONS = ["process.spawn", "ui"] as const
const CONTEXT_PERMISSION = "agent.context"
const DECLARED_PERMISSIONS: readonly string[] = [
  ...LIST_PERMISSIONS,
  ...FLAG_PERMISSIONS,
  CONTEXT_PERMISSION,
]

/** A `sha256` as §1.1 writes it: 64 lowercase hex characters. Shared with provenance checks. */
export const SHA256_HEX = /^[0-9a-f]{64}$/
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
/** One reverse-DNS label: lowercase alphanumerics, hyphens inside, never leading or trailing. */
const LABEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export type ManifestRead =
  | { readonly ok: true; readonly manifest: CapabilityManifest }
  | { readonly ok: false; readonly refusal: CapabilityRefusal }

/** The outcome of reading a §1.2 permissions object on its own (a worker declares one too). */
export type PermissionsRead =
  | { readonly ok: true; readonly permissions: CapabilityPermissions }
  | { readonly ok: false; readonly refusal: CapabilityRefusal }

/** Internal refusal: thrown by the field readers, converted to a result at the boundary. */
class ManifestRefusal extends Error {
  // Written out rather than as a parameter property: this module is on the entry point's import
  // graph, which Node runs under strip-only type stripping, and a parameter property is syntax
  // that mode rejects at load time — it takes the whole process down before boot can refuse.
  readonly refusal: CapabilityRefusal

  constructor(refusal: CapabilityRefusal) {
    super(refusal.message)
    this.refusal = refusal
  }
}

function refuse(field: string, message: string): never {
  throw new ManifestRefusal({ code: "invalid_manifest", field, message })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isKind(value: string): value is CapabilityKind {
  return (KINDS as readonly string[]).includes(value)
}

function isChannel(value: string): value is UpdateChannel {
  return (CHANNELS as readonly string[]).includes(value)
}

function isRuntimeForKind(runtime: string, kind: CapabilityKind): runtime is CapabilityRuntime {
  return RUNTIMES_BY_KIND[kind].some((allowed) => allowed === runtime)
}

/** §1.1 `id`: reverse-DNS, so at least two labels. Shared with the team reader's worker ids. */
export function isReverseDns(id: string): boolean {
  const labels = id.split(".")
  return labels.length >= 2 && labels.every((label) => LABEL.test(label))
}

/** §1.1 `version`: semver, immutable per published version. Shared with a worker's skill pins. */
export function isSemver(version: string): boolean {
  return SEMVER.test(version)
}

/** §1.1 `entrypoint`: a relative path or a URL, never an absolute path. */
function isAbsolutePath(entrypoint: string): boolean {
  return (
    entrypoint.startsWith("/") || entrypoint.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(entrypoint)
  )
}

function requireString(field: string, value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    refuse(field, `capability manifest ${field} is required`)
  }
  return value
}

function requireDigest(field: string, value: unknown): string {
  if (typeof value !== "string" || !SHA256_HEX.test(value)) {
    refuse(field, `capability manifest ${field} must be a 64-character lowercase hex digest`)
  }
  return value
}

function readStringList(field: string, value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    refuse(field, `capability manifest ${field} must be a list of non-empty strings`)
  }
  return value.map((entry: unknown) => {
    if (typeof entry !== "string" || entry.length === 0) {
      refuse(field, `capability manifest ${field} must be a list of non-empty strings`)
    }
    return entry
  })
}

/** §1.2 `fs.read`/`fs.write`: paths or globs, and `**` is rejected outright. */
function readPathList(field: string, value: unknown): readonly string[] {
  const paths = readStringList(field, value)
  if (paths.some((path) => path.includes("**"))) {
    refuse(field, `capability manifest ${field} rejects "**"`)
  }
  return paths
}

/** §1.2 `net.hosts`: explicit hostnames, so no wildcard anywhere in the entry. */
function readHostList(field: string, value: unknown): readonly string[] {
  const hosts = readStringList(field, value)
  if (hosts.some((host) => host.includes("*"))) {
    refuse(field, `capability manifest ${field} must be explicit hostnames`)
  }
  return hosts
}

function readIntegrity(value: unknown, at: string): CapabilityIntegrity {
  if (!isRecord(value)) refuse(at, `capability manifest ${at} is required`)
  return {
    sha256: requireDigest(`${at}.sha256`, value.sha256),
    publisher: requireString(`${at}.publisher`, value.publisher),
  }
}

function readAgentContext(field: string, value: unknown): AgentContextPermission {
  const message = `capability manifest ${field} must be an object with a non-negative integer maxBytes`
  if (!isRecord(value)) refuse(field, message)
  const maxBytes = value.maxBytes
  if (typeof maxBytes !== "number" || !Number.isInteger(maxBytes) || maxBytes < 0) {
    refuse(field, message)
  }
  return { maxBytes }
}

function readPermissions(value: unknown): CapabilityPermissions {
  // §1.1: absent means no permissions, never "all of them".
  if (value === undefined) return {}
  if (!isRecord(value)) refuse("permissions", "capability manifest permissions must be an object")

  const permissions: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    const field = `permissions.${key}`
    const entry = value[key]
    if (!DECLARED_PERMISSIONS.includes(key)) {
      refuse(field, `capability manifest ${field} is not a declared permission`)
    }
    if ((LIST_PERMISSIONS as readonly string[]).includes(key)) {
      permissions[key] =
        key === "net.hosts" ? readHostList(field, entry) : readPathList(field, entry)
    } else if ((FLAG_PERMISSIONS as readonly string[]).includes(key)) {
      if (typeof entry !== "boolean") {
        refuse(field, `capability manifest ${field} must be a boolean`)
      }
      permissions[key] = entry
    } else {
      permissions[key] = readAgentContext(field, entry)
    }
  }
  // Every key was checked against DECLARED_PERMISSIONS and read into its own shape above.
  return permissions as CapabilityPermissions
}

function readPlatforms(value: unknown): Readonly<Record<string, CapabilityPlatform>> {
  if (!isRecord(value)) refuse("platforms", "capability manifest platforms is required")
  const names = Object.keys(value)
  if (names.length === 0) {
    refuse("platforms", "capability manifest platforms must declare at least one platform")
  }
  const platforms: Record<string, CapabilityPlatform> = {}
  for (const name of names) {
    const at = `platforms.${name}`
    const entry = value[name]
    if (!isRecord(entry)) refuse(at, `capability manifest ${at} is required`)
    platforms[name] = {
      artifact: requireString(`${at}.artifact`, entry.artifact),
      integrity: readIntegrity(entry.integrity, `${at}.integrity`),
    }
  }
  return platforms
}

function readUpdates(value: unknown): CapabilityUpdates {
  if (!isRecord(value)) refuse("updates", "capability manifest updates is required")
  const channel = requireString("updates.channel", value.channel)
  if (!isChannel(channel)) {
    refuse(
      "updates.channel",
      `capability manifest updates.channel is not one of: ${CHANNELS.join(", ")}`,
    )
  }
  return { channel, feedId: requireString("updates.feedId", value.feedId) }
}

function buildManifest(source: Record<string, unknown>): CapabilityManifest {
  const id = requireString("id", source.id)
  if (!isReverseDns(id)) refuse("id", "capability manifest id is not reverse-DNS")

  const version = requireString("version", source.version)
  if (!isSemver(version)) refuse("version", "capability manifest version is not semver")

  const kind = requireString("kind", source.kind)
  if (!isKind(kind)) {
    refuse("kind", `capability manifest kind is not one of: ${KINDS.join(", ")}`)
  }

  const runtime = requireString("runtime", source.runtime)
  if (!isRuntimeForKind(runtime, kind)) {
    refuse("runtime", "capability manifest runtime does not match kind")
  }

  const entrypoint = requireString("entrypoint", source.entrypoint)
  if (isAbsolutePath(entrypoint)) refuse("entrypoint", "capability manifest entrypoint is absolute")

  const minHarnessVersion = requireString("minHarnessVersion", source.minHarnessVersion)
  if (!isSemver(minHarnessVersion)) {
    refuse("minHarnessVersion", "capability manifest minHarnessVersion is not semver")
  }

  return {
    id,
    version,
    kind,
    runtime,
    entrypoint,
    permissions: readPermissions(source.permissions),
    integrity: readIntegrity(source.integrity, "integrity"),
    minHarnessVersion,
    platforms: readPlatforms(source.platforms),
    updates: readUpdates(source.updates),
  }
}

/** Reads and validates one §1.1 manifest. Never throws for a malformed one: it refuses it. */
export function readCapabilityManifest(input: unknown): ManifestRead {
  if (!isRecord(input)) {
    return {
      ok: false,
      refusal: {
        code: "invalid_manifest",
        field: "manifest",
        message: "capability manifest must be an object",
      },
    }
  }
  try {
    return { ok: true, manifest: buildManifest(input) }
  } catch (error) {
    if (error instanceof ManifestRefusal) return { ok: false, refusal: error.refusal }
    throw error
  }
}

/**
 * Reads and validates one §1.2 permissions object on its own.
 *
 * The team reader uses this instead of a second permissions reader, so a worker's declared
 * permissions are exactly as strict as a capability's: the same declared keys, the same `**`
 * rejection, the same explicit hostnames, the same `agent.context` byte budget. A caller that
 * passed `undefined` gets `{}` — §1.1's "absent means no permissions", never "all of them".
 */
export function readCapabilityPermissions(input: unknown): PermissionsRead {
  try {
    return { ok: true, permissions: readPermissions(input) }
  } catch (error) {
    if (error instanceof ManifestRefusal) return { ok: false, refusal: error.refusal }
    throw error
  }
}
