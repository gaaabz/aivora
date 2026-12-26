import type { AuditEvent, AuditRecord, AuditRecordInput } from "@aivora/contracts"
import { SHA256_HEX } from "./capability-manifest.ts"

/**
 * The append-only audit (S4 d / T5, `docs/HARNESS-CONTRACT.md` §7).
 *
 * ## Where it lives, and why
 *
 * In memory, in append order, with a **persistence seam** (`AuditSink`) rather than a file of
 * its own. Three reasons, recorded because this is a decision and not an accident:
 *
 *  - the permission check runs *before* every tool call and must be synchronous and total; a
 *    log that answers with a file write would make the gate async and its records
 *    best-effort, and a permission decision that is recorded only when a write succeeds is not
 *    a check,
 *  - no storage directory, rotation policy or retention rule exists in this unit's contract yet
 *    — §7 says rotation is a user action — so the log must not invent one; the sink is where a
 *    durable, append-only writer attaches without the gate changing a line,
 *  - order and completeness are then properties of one array: `records()` answers every record
 *    ever appended, in the order it was appended, and cannot answer less.
 *
 * ## Append-only, made observable
 *
 * There is no update, no remove, no clear, no truncate and no rotate — not "refused", simply
 * not part of the surface. `records()` hands out a frozen copy, so a caller cannot shorten or
 * reorder the log by mutating what it received, and the records themselves are deep-frozen
 * copies, so neither the caller's input object nor the returned record can rewrite history.
 * §7: the log is never truncated by the app.
 *
 * ## What it will not store
 *
 * The record's fields are a closed set per §7 event. A record carrying any other field — the
 * arguments themselves, say — is refused with a `TypeError` naming the field and never echoing
 * its value, so "the audit holds the digest and never the arguments" is structural rather than
 * a rule every future writer has to remember. A `tool.call` digest must be 64 lowercase hex
 * characters and its duration a non-negative finite number, which is the one promise §4 d makes
 * about the record's own content.
 */

/** Where records go besides this process: an append-only seam, never a rewrite. */
export interface AuditSink {
  /** Called once per appended record, in order, before the log returns it. */
  append(record: AuditRecord): void
}

export interface AuditLogOptions {
  /** The persistence seam. The only way a record leaves this process (§7). */
  readonly sink?: AuditSink
  /** Injectable clock, so a test can pin a timestamp. Defaults to `Date.now`. */
  readonly now?: () => number
}

export interface AuditLog {
  /**
   * Appends one §7 record and answers the record as stored, with its `seq` and `timestamp`.
   * A record that is not §7's shape is refused and stored nowhere.
   */
  append(input: AuditRecordInput): AuditRecord
  /** Every record ever appended, in append order. A frozen copy: nothing can truncate it. */
  records(): readonly AuditRecord[]
}

/**
 * The fields each event may carry, besides `event`, `seq` and `timestamp`: §7's seven events plus
 * §4 g's additions, which add records and never replace §7's. This table is what makes "never the
 * arguments" enforceable: an event has no room for a field it does not declare, and no event
 * declares the arguments.
 */
const RECORD_FIELDS: Readonly<Record<AuditEvent, readonly string[]>> = {
  "capability.transition": ["id", "version", "from", "to", "actor", "reason", "result"],
  "capability.consent": ["id", "version", "permissions", "actor"],
  "session.start": ["agentId", "adapter", "sessionId", "grants"],
  "session.end": ["agentId", "adapter", "sessionId", "grants", "outcome"],
  // §4 f/§4 g's addition to §7's table: the §8 limit the harness enforced, and what it measured.
  "session.limit": ["sessionId", "limit", "observed", "maximum", "reason"],
  // T10's addition to §7's table (S3 b): one skill load, recorded by the digest it verified.
  "skill.load": ["id", "version", "sha256", "result", "reason"],
  "tool.call": ["capabilityId", "tool", "argumentsDigest", "durationMs", "result", "reason"],
  "webview.navigate": ["profile", "url"],
  // T12's addition (S5 b): a document the browser refused, with the blocked origin when there is
  // one. The URL is §7's own field for a webview record; the refusal is not a navigation.
  "webview.refused": ["profile", "url", "origin", "reason"],
  "secret.resolve": ["capabilityId", "handle", "outcome"],
  // §4 g's additions: a delegation accepted or refused (S2), and a worker completion. Both hold a
  // digest of what was submitted and never the submission.
  delegation: ["delegationId", "directorId", "workerId", "result", "reason", "requestDigest"],
  completion: ["delegationId", "workerId", "outcome", "result", "reason", "reportDigest"],
}

/** The events whose record holds a digest in place of the data it describes (§4 d, §4 g). */
const DIGEST_FIELDS: Readonly<Record<string, readonly string[]>> = {
  "tool.call": ["argumentsDigest"],
  delegation: ["requestDigest"],
  completion: ["reportDigest"],
  "skill.load": ["sha256"],
}

/**
 * Fields an event declares but may omit. Everything else its event declares is required, so a
 * record can never be thinner than the evidence its event promises.
 *
 * One entry, and it is deliberate: a refused document has a blocked origin *when the refusal is
 * about an origin* — an unparseable URL or a failed load has none, and inventing a placeholder for
 * it would put a value in the log that no measurement produced.
 */
const OPTIONAL_FIELDS: Readonly<Record<string, readonly string[]>> = {
  "webview.refused": ["origin"],
}

function refuse(field: string, message: string): never {
  throw new TypeError(`audit record ${field}: ${message}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Frozen all the way down, so no nested object can be rewritten after the fact. */
function freezeDeep<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value
  Object.freeze(value)
  for (const entry of Object.values(value)) freezeDeep(entry)
  return value
}

/**
 * The event a record claims, or a refusal. The event name is the only field read before the
 * field table applies, so an unknown event cannot select a permissive table.
 */
function readEvent(input: unknown): AuditEvent {
  if (!isRecord(input)) refuse("record", "must be an object")
  const event = input.event
  if (typeof event !== "string") refuse("event", "is required")
  if (!Object.hasOwn(RECORD_FIELDS, event)) {
    refuse("event", `is not one of §7's events: ${Object.keys(RECORD_FIELDS).join(", ")}`)
  }
  return event as AuditEvent
}

/** §4 d/§4 g: every digest is 64 lowercase hex characters, and a duration is a real duration. */
function checkFields(event: AuditEvent, body: Record<string, unknown>): void {
  for (const field of DIGEST_FIELDS[event] ?? []) {
    const digest = body[field]
    if (typeof digest !== "string" || !SHA256_HEX.test(digest)) {
      refuse(field, "must be a 64-character lowercase hex digest of the data it stands for")
    }
  }
  if (event !== "tool.call") return
  const duration = body.durationMs
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0) {
    refuse("durationMs", "must be a non-negative finite number of milliseconds")
  }
}

/**
 * A fresh record built from the fields its event declares, and nothing else the caller passed.
 * The copy is what lets the log freeze its own record without freezing the caller's objects.
 */
function readRecord(input: unknown, seq: number, timestamp: string): AuditRecord {
  const event = readEvent(input)
  const source = input as Record<string, unknown>
  const declared = RECORD_FIELDS[event]

  for (const field of Object.keys(source)) {
    if (field !== "event" && !declared.includes(field)) {
      // Names the field and never its value: a refused record may hold anything, including a
      // secret, and the refusal goes to a log (§6).
      refuse(field, `is not a field of ${event}`)
    }
  }

  const body: Record<string, unknown> = {}
  const optional = OPTIONAL_FIELDS[event] ?? []
  for (const field of declared) {
    if (!Object.hasOwn(source, field)) {
      if (optional.includes(field)) continue
      refuse(field, `is required by ${event}`)
    }
    body[field] = source[field]
  }
  checkFields(event, body)

  const stored = structuredClone(body)
  return { ...stored, event, seq, timestamp } as AuditRecord
}

export function createAuditLog(options: AuditLogOptions = {}): AuditLog {
  const appended: AuditRecord[] = []
  const now = options.now ?? Date.now

  return {
    append(input: AuditRecordInput): AuditRecord {
      const record = freezeDeep(
        readRecord(input, appended.length + 1, new Date(now()).toISOString()),
      )
      // The seam runs first: a record the persistence seam refused is not in the log either,
      // so what `records()` answers is never more than what was persisted.
      options.sink?.append(record)
      appended.push(record)
      return record
    },

    records(): readonly AuditRecord[] {
      // A fresh frozen copy each call: the array handed out cannot shorten or reorder the log.
      return Object.freeze([...appended])
    },
  }
}
