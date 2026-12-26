import type { CapabilityState } from "@aivora/contracts"

/**
 * §1.3's lifecycle as the one table a transition is checked against (S4 b / T3).
 *
 * The chain `discovered → verified → installed → enabled → running` is not the only edge list a
 * real lifecycle needs, so the table is explicit rather than a next-pointer: a state names every
 * state it may become, and anything not named is refused. The edges that matter for this unit:
 *
 *  - `verified` is reachable only from `discovered` or `failed`, never from a state that already
 *    implies a verified artifact was replaced;
 *  - `installed` is reachable only from `verified`, which is what makes a tampered artifact
 *    unable to reach it: no other state can be named `installed` from;
 *  - `failed` is reachable from every live state (an artifact can break at any point) and leads
 *    back to `verified` once the bytes are fixed, or out of the lifecycle.
 *
 * `failed → installed` (the §1.3 rollback of the previous known-good version) is deliberately
 * absent: it would be a path to `installed` that carries no measured provenance, and rollback is
 * a versioned operation that arrives with the version store, not with a bare edge.
 */

const NEXT_STATES: Readonly<Record<CapabilityState, readonly CapabilityState[]>> = {
  discovered: ["verified", "failed", "uninstalled"],
  verified: ["installed", "failed", "uninstalled"],
  installed: ["enabled", "disabled", "failed", "uninstalled"],
  enabled: ["running", "disabled", "failed", "uninstalled"],
  running: ["disabled", "failed", "uninstalled"],
  disabled: ["enabled", "failed", "uninstalled"],
  failed: ["verified", "disabled", "uninstalled"],
  uninstalled: [],
}

/** Every state `state` may move to, in the order §1.3 names them. */
export function nextStatesOf(state: CapabilityState): readonly CapabilityState[] {
  return NEXT_STATES[state]
}

/** Whether §1.3 allows one move. A same-state "transition" is not an edge. */
export function canTransition(from: CapabilityState, to: CapabilityState): boolean {
  return NEXT_STATES[from].includes(to)
}
