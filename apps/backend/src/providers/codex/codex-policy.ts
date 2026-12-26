import type { InteractionMode, RuntimeMode } from "@aivora/contracts"

export type CodexApprovalPolicy =
  | "untrusted"
  | "on-request"
  | {
      readonly granular: {
        readonly sandbox_approval: boolean
        readonly rules: boolean
        readonly skill_approval: boolean
        readonly request_permissions: boolean
        readonly mcp_elicitations: boolean
      }
    }

export type CodexApprovalsReviewer = "user" | "auto_review"

export type CodexSandboxPolicy =
  | { readonly type: "readOnly" }
  | { readonly type: "workspaceWrite" }
  | { readonly type: "dangerFullAccess" }

export interface CodexTurnPolicy {
  readonly approvalPolicy: CodexApprovalPolicy
  readonly approvalsReviewer: CodexApprovalsReviewer
  readonly sandboxPolicy: CodexSandboxPolicy
}

export const DEFAULT_RUNTIME_MODE: RuntimeMode = "full-access"

export function codexTurnPolicy(mode: RuntimeMode): CodexTurnPolicy {
  switch (mode) {
    case "approval-required":
      return {
        approvalPolicy: "untrusted",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "readOnly" },
      }
    case "auto-accept-edits":
      return {
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "workspaceWrite" },
      }
    case "auto":
      return {
        approvalPolicy: "on-request",
        approvalsReviewer: "auto_review",
        sandboxPolicy: { type: "workspaceWrite" },
      }
    case "full-access":
      return {
        approvalPolicy: {
          granular: {
            sandbox_approval: false,
            rules: false,
            skill_approval: false,
            request_permissions: false,
            mcp_elicitations: true,
          },
        },
        approvalsReviewer: "user",
        sandboxPolicy: { type: "dangerFullAccess" },
      }
  }
}

export interface CodexCollaborationMode {
  readonly mode: InteractionMode
  readonly settings: {
    readonly model: string
    readonly reasoning_effort: string | null
    readonly developer_instructions: null
  }
}

export function codexCollaborationMode(
  mode: InteractionMode,
  model: string,
  effort: string | null,
): CodexCollaborationMode {
  return { mode, settings: { model, reasoning_effort: effort, developer_instructions: null } }
}
