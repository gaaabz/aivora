import type {
  CapabilityManifest,
  CapabilityProvenance,
  CapabilityRefusal,
  CapabilityRegistration,
  CapabilityTransitionOutcome,
  CapabilityTransitionRequest,
  RegisteredCapability,
} from "@aivora/contracts"
import { canTransition } from "./capability-lifecycle.ts"
import { readCapabilityManifest, SHA256_HEX } from "./capability-manifest.ts"

/**
 * The capability registry (S4 a / T2): register, list and refuse, per §1.1/§1.3, plus the
 * lifecycle transitions of §1.3 (S4 b / T3).
 *
 * It is a library, not an endpoint yet: no HTTP surface, no I/O, no audit. Registration records
 * discovery only; a transition moves the state along the §1.3 table and nothing else, and the
 * caller appends the returned `capability.transition` to the audit log.
 *
 * Four invariants:
 *  - a malformed manifest is refused, never coerced or partially stored,
 *  - an `id` is registered at most once; a second registration is a refusal, not an overwrite,
 *  - a transition off the §1.3 table is refused and leaves the state untouched, so nothing can
 *    reach `installed` without having been `verified` first,
 *  - `verified` carries provenance that was measured elsewhere and is validated here; a caller
 *    cannot name the state `verified` without evidence, provenance is recorded on no other
 *    state, and every later transition carries the provenance it was verified with.
 *
 * The registry never decides whether an artifact matches: it holds no reader for it. That is
 * `capability-verification.ts`, which measures the bytes and only then asks for the transition.
 *
 * Listing is deterministic: same set of capabilities, same order, on every machine.
 */

export interface CapabilityRegistry {
  /** Validates and registers one manifest. A refusal stores nothing. */
  register(manifest: unknown): CapabilityRegistration
  /** Every registered capability, ordered by `id`. */
  list(): readonly RegisteredCapability[]
  /** One capability by `id`, or `undefined` when that id is not registered. */
  get(id: string): RegisteredCapability | undefined
  /**
   * Moves one capability along §1.3. A refusal stores nothing and names its reason; the returned
   * transition describes the attempt either way, so the audit records refusals too.
   */
  transition(id: string, request: CapabilityTransitionRequest): CapabilityTransitionOutcome
}

/**
 * Codepoint order, not `localeCompare`: the listing must be identical everywhere, whatever
 * locale the OS reports.
 */
function compareIds(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function freezeDeep(value: unknown): void {
  if (typeof value !== "object" || value === null) return
  Object.freeze(value)
  for (const entry of Object.values(value)) freezeDeep(entry)
}

/** The reader builds a manifest no caller object survives in, so freezing it is safe here. */
function freezeManifest(manifest: CapabilityManifest): CapabilityManifest {
  freezeDeep(manifest)
  return manifest
}

/**
 * Why a `verified` transition cannot be recorded, or the provenance to record when it can.
 *
 * Provenance is validated here, not trusted: the transition is the only way to `verified`, so
 * `installed` is unreachable for anything whose evidence is missing or malformed.
 */
type ProvenanceCheck =
  | { readonly ok: true; readonly provenance: CapabilityProvenance }
  | { readonly ok: false; readonly refusal: CapabilityRefusal }

function checkProvenance(provenance: CapabilityProvenance | undefined): ProvenanceCheck {
  const refuse = (field: string, message: string): ProvenanceCheck => ({
    ok: false,
    refusal: { code: "illegal_transition", field, message },
  })
  if (provenance === undefined) {
    return refuse(
      "provenance",
      "a verified transition requires the provenance measured from the artifact",
    )
  }
  if (!SHA256_HEX.test(provenance.sha256)) {
    return refuse(
      "provenance.sha256",
      "capability provenance sha256 must be a 64-character lowercase hex digest",
    )
  }
  for (const field of ["publisher", "platform", "artifact"] as const) {
    if (provenance[field].length === 0) {
      return refuse(`provenance.${field}`, `capability provenance ${field} is required`)
    }
  }
  return { ok: true, provenance: freezeProvenance(provenance) }
}

/** A fresh, frozen provenance record: nothing the caller still holds survives into the state. */
function freezeProvenance(provenance: CapabilityProvenance): CapabilityProvenance {
  return Object.freeze({
    sha256: provenance.sha256,
    publisher: provenance.publisher,
    platform: provenance.platform,
    artifact: provenance.artifact,
  })
}

export function createCapabilityRegistry(): CapabilityRegistry {
  const registered = new Map<string, RegisteredCapability>()

  return {
    register(input: unknown): CapabilityRegistration {
      const read = readCapabilityManifest(input)
      if (!read.ok) return { ok: false, refusal: read.refusal }

      const manifest = freezeManifest(read.manifest)
      if (registered.has(manifest.id)) {
        return {
          ok: false,
          refusal: {
            code: "duplicate_capability",
            field: "id",
            message: `capability id is already registered: ${manifest.id}`,
          },
        }
      }

      const capability: RegisteredCapability = Object.freeze({
        manifest,
        state: "discovered" as const,
      })
      registered.set(manifest.id, capability)
      return { ok: true, capability }
    },

    list(): readonly RegisteredCapability[] {
      return [...registered.values()].sort((left, right) =>
        compareIds(left.manifest.id, right.manifest.id),
      )
    },

    get(id: string): RegisteredCapability | undefined {
      return registered.get(id)
    },

    transition(id: string, request: CapabilityTransitionRequest): CapabilityTransitionOutcome {
      const current = registered.get(id)
      if (current === undefined) {
        return {
          ok: false,
          refusal: {
            code: "unknown_capability",
            field: "id",
            message: `capability is not registered: ${id}`,
          },
          transition: undefined,
        }
      }

      // A refused attempt is still a transition to record; its reason is the refusal code, so
      // the audit carries a machine-readable "why" beside the human prose of the refusal.
      const refused = (refusal: CapabilityRefusal): CapabilityTransitionOutcome => ({
        ok: false,
        refusal,
        transition: {
          id: current.manifest.id,
          version: current.manifest.version,
          from: current.state,
          to: request.to,
          actor: request.actor,
          reason: refusal.code,
          result: "refused",
        },
      })

      if (!canTransition(current.state, request.to)) {
        return refused({
          code: "illegal_transition",
          field: "state",
          message: `capability state cannot move from ${current.state} to ${request.to}`,
        })
      }
      if (request.reason.length === 0) {
        return refused({
          code: "illegal_transition",
          field: "reason",
          message: "a capability transition requires a reason",
        })
      }

      // Provenance is written once, by the `verified` transition, and then travels with the
      // capability: what an `installed` or `enabled` state reports is still the measurement.
      let provenance: CapabilityProvenance | undefined = current.provenance
      if (request.to === "verified") {
        const check = checkProvenance(request.provenance)
        if (!check.ok) return refused(check.refusal)
        provenance = check.provenance
      } else if (request.provenance !== undefined) {
        return refused({
          code: "illegal_transition",
          field: "provenance",
          message: "only a verified transition records provenance",
        })
      }

      const next: RegisteredCapability = Object.freeze({
        manifest: current.manifest,
        state: request.to,
        ...(provenance === undefined ? {} : { provenance }),
      })
      registered.set(id, next)
      return {
        ok: true,
        capability: next,
        transition: {
          id: next.manifest.id,
          version: next.manifest.version,
          from: current.state,
          to: request.to,
          actor: request.actor,
          reason: request.reason,
          result: "accepted",
        },
      }
    },
  }
}
