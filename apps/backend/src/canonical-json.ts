import { createHash } from "node:crypto"

/**
 * Canonical JSON and the arguments digest (S4 d / T5).
 *
 * §7 records a `tool.call` as a digest of its arguments and never the arguments. For that
 * digest to be evidence, two calls that differ only in the order the caller happened to write
 * their keys must digest the same, and any change of a value must digest differently. So the
 * digest is `sha256` over a **canonical** form, defined here and nowhere else:
 *
 *  - object keys are sorted by code unit (`<`, never `localeCompare`, so the answer does not
 *    depend on the machine's locale) at every depth,
 *  - arrays keep their order: `[1,2]` and `[2,1]` are different arguments,
 *  - scalars are written exactly as JSON writes them: no whitespace anywhere, JSON string
 *    escaping, `null`/`true`/`false` as themselves,
 *  - an `undefined` object property is omitted and an `undefined` array element becomes `null`,
 *    which is what a JSON round trip does to both.
 *
 * Anything JSON cannot carry — a bigint, a function, a symbol, a non-finite number, a circular
 * reference — is refused with a `TypeError` naming the **path** of the offending value and
 * never the value: this function is on the path of an audit record, and §6 forbids a secret
 * reaching a log. The arguments arrive as parsed JSON, so a refusal here is a harness defect,
 * not a policy decision: it throws instead of being recorded as one.
 */

function refuse(at: string, what: string): never {
  throw new TypeError(`cannot digest ${at}: ${what}`)
}

/** Code-unit order, for the reason §1.1's listing gives: the same answer on every machine. */
function compareKeys(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function write(value: unknown, at: string, seen: Set<object>): string {
  switch (typeof value) {
    case "string":
      return JSON.stringify(value)
    case "number":
      if (!Number.isFinite(value)) refuse(at, "a non-finite number is not JSON data")
      return JSON.stringify(value)
    case "boolean":
      return value ? "true" : "false"
    case "undefined":
      // Only reachable as an array element; the array writer turns those into `null` first.
      return refuse(at, "undefined is not JSON data")
    case "object":
      break
    default:
      return refuse(at, `a ${typeof value} is not JSON data`)
  }

  if (value === null) return "null"
  if (seen.has(value)) refuse(at, "a circular reference is not JSON data")
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      const written = value.map((entry, index) =>
        entry === undefined ? "null" : write(entry, `${at}[${index}]`, seen),
      )
      return `[${written.join(",")}]`
    }

    const record = value as Record<string, unknown>
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort(compareKeys)
    const written = keys.map(
      (key) => `${JSON.stringify(key)}:${write(record[key], `${at}.${key}`, seen)}`,
    )
    return `{${written.join(",")}}`
  } finally {
    // Pop the current path, so the same object may legitimately appear twice as siblings.
    seen.delete(value)
  }
}

/**
 * The canonical JSON of one value. `at` names the root in a refusal message, so a caller can
 * say `arguments.nested.token` rather than a bare path.
 */
export function canonicalJson(value: unknown, at = "value"): string {
  return write(value, at, new Set<object>())
}

/**
 * §7's `argumentsDigest`: `sha256` over the canonical JSON of a tool call's arguments, as 64
 * lowercase hex characters. The arguments are read here and leave as 64 characters.
 */
export function argumentsDigest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value, "arguments"), "utf8").digest("hex")
}
