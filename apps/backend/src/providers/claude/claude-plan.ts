import type { ProposedPlanItem, TurnItemBase } from "@aivora/contracts"
import type { PermissionResult } from "@anthropic-ai/claude-agent-sdk"

export const EXIT_PLAN_MODE_TOOL = "ExitPlanMode"

export const PLAN_CAPTURED_MESSAGE =
  "The client captured your proposed plan and showed it to the user. Stop here and wait for the user's response before doing anything else."

export function capturePlan(
  base: Omit<TurnItemBase, "status">,
  input: Record<string, unknown>,
): { readonly item: ProposedPlanItem; readonly result: PermissionResult } {
  const markdown = typeof input.plan === "string" ? input.plan : ""
  return {
    item: {
      ...base,
      completedAt: base.updatedAt,
      status: "completed",
      type: "proposed_plan",
      markdown,
      streaming: false,
    },
    result: { behavior: "deny", message: PLAN_CAPTURED_MESSAGE },
  }
}
