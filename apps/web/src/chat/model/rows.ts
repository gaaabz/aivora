import type {
  ApprovalRequestItem,
  ItemStatus,
  PieceMediaFile,
  PromptReference,
  TodoStep,
  UserInputRequestItem,
  UserMessageAttachment,
} from "@aivora/contracts"
import type { LiveLote } from "@/lotes/thread-lotes"
import type { HandoffEndpoint } from "../handoff-model"

/**
 * The row model the timeline draws. Authored here, not copied: t3code's timeline logic
 * (`MessagesTimeline.logic.ts`, 2.972 lines) is level B — it depends on `@t3tools/*` — so M3
 * derives its own rows from the ACP stream and reuses t3code's class strings in the rows instead.
 *
 * Every row is plain data: no React, no timers, no store, no protocol codecs. `id` is derived from
 * the ACP identity of the thing the row shows (a `messageId`, a `toolCallId`, a `terminalId`, a
 * `planId`), so a re-run over the same notifications yields the same rows in the same order.
 */
export type ChatRow =
  | UserMessageRow
  | AssistantMessageRow
  | ReasoningRow
  | ToolCallRow
  | CommandRow
  | PlanRow
  | NoticeRow
  | ErrorRow

/** A message that is still receiving chunks, or one that ended. */
export type MessageState = "streaming" | "complete"

/**
 * The lifecycle of a work entry, in the terms the timeline draws. It follows the ACP status the
 * notification carries: `pending` starts an entry, `in_progress` is an update, and `completed`,
 * `failed` and `cancelled` are terminal.
 */
export type WorkState = "started" | "updated" | "completed" | "failed" | "cancelled"

/** A message the user sent, assembled from the chunks of one `messageId`. */
export interface UserMessageRow {
  readonly kind: "user-message"
  readonly id: string
  readonly text: string
}

/** A message the agent sent. Chunks of one `messageId` coalesce into it. */
export interface AssistantMessageRow {
  readonly kind: "assistant-message"
  readonly id: string
  readonly text: string
  readonly state: MessageState
}

/** An agent reasoning block, the thought mirror of an assistant message. */
export interface ReasoningRow {
  readonly kind: "reasoning"
  readonly id: string
  readonly text: string
  readonly state: MessageState
}

/** The file a tool call changed, with the counts a diff label shows. */
export interface FileChange {
  readonly path: string
  readonly additions: number
  readonly deletions: number
  /** The patch as the agent sent it, when it sent one (`git_patch`). */
  readonly patch: string | null
}

/** A tool call: what it is, where it is in its lifecycle, and what it produced. */
export interface ToolCallRow {
  readonly kind: "tool-call"
  readonly id: string
  readonly toolCallId: string
  readonly title: string
  readonly toolKind: string | null
  readonly state: WorkState
  /** The text the tool produced, or `null` when it produced none. */
  readonly output: string | null
  /** The file change the tool reported, when it reported one. */
  readonly fileChange: FileChange | null
}

/**
 * A command an agent ran in its own terminal. It is a row of its own rather than a tool call
 * because what it carries is different in kind: one command, its combined output and its exit
 * status, which is what makes a failure legible without a log.
 */
export interface CommandRow {
  readonly kind: "command"
  readonly id: string
  readonly terminalId: string
  readonly command: string
  readonly cwd: string | null
  /** The terminal's output so far, decoded from the base64 the protocol sends. */
  readonly output: string
  readonly exitCode: number | null
  readonly signal: string | null
  readonly state: WorkState
}

/** One entry of a plan. */
export interface PlanEntryRow {
  readonly content: string
  readonly priority: string
  readonly status: string
}

/** A plan (a todo list). A later update for the same `planId` replaces its entries in place. */
export interface PlanRow {
  readonly kind: "plan"
  readonly id: string
  readonly planId: string
  readonly entries: readonly PlanEntryRow[]
}

/** An agent session notice — a warning the session reported outside the conversation. */
export interface NoticeRow {
  readonly kind: "notice"
  readonly id: string
  readonly severity: string
  readonly title: string
  readonly description: string | null
}

/** A session-level failure, reported with the idle transition that ended the turn. */
export interface ErrorRow {
  readonly kind: "error"
  readonly id: string
  readonly code: number | null
  readonly message: string
}

export type ProviderRowStatus = ItemStatus

export type ProviderRow =
  | ProviderUserRow
  | ProviderAssistantRow
  | ProviderThinkingRow
  | ProviderWorkGroupRow
  | ProviderTodoRow
  | ProviderPlanRow
  | ProviderNoticeRow
  | ProviderErrorRow
  | ProviderCompactionRow
  | ProviderInterruptionRow
  | ProviderRequestRow
  | ProviderTurnHeaderRow
  | ProviderActivityRow
  | ProviderHandoffRow
  | ProviderLoteRow
  | ProviderBrandRow
  | ProviderRecreationRow
  | ProviderVideoRow

export interface ProviderUserRow {
  readonly kind: "provider-user"
  readonly id: string
  readonly text: string
  readonly attachments?: readonly UserMessageAttachment[]
  readonly references?: readonly PromptReference[]
  readonly steered: boolean
  readonly at?: string | null
  readonly status: ProviderRowStatus
}

export interface ProviderAssistantRow {
  readonly kind: "provider-assistant"
  readonly id: string
  readonly text: string
  readonly streaming: boolean
  readonly at?: string | null
  readonly status: ProviderRowStatus
}

export interface ProviderThinkingRow {
  readonly kind: "provider-thinking"
  readonly id: string
  readonly label: string
  readonly active: boolean
  readonly count: number
  readonly text: string
  readonly preview: string
  readonly status: ProviderRowStatus
}

export type ProviderWorkEntry =
  | (Omit<ProviderThinkingRow, "kind" | "count"> & { readonly kind: "thinking" })
  | {
      readonly kind: "command"
      readonly id: string
      readonly label: string
      readonly command: string
      readonly output: string | null
      readonly exitCode: number | null
      readonly status: ProviderRowStatus
    }
  | {
      readonly kind: "file-change"
      readonly id: string
      readonly path: string
      readonly additions: number
      readonly deletions: number
      readonly diff: string | null
      readonly status: ProviderRowStatus
    }
  | {
      readonly kind: "file-search"
      readonly id: string
      readonly pattern: string
      readonly results: readonly string[]
      readonly status: ProviderRowStatus
    }
  | {
      readonly kind: "web-search"
      readonly id: string
      readonly patterns: readonly string[]
      readonly results: readonly string[]
      readonly status: ProviderRowStatus
    }
  | {
      readonly kind: "tool"
      readonly id: string
      readonly name: string
      readonly detail?: string
      readonly videoTarget?: string
      readonly read: boolean
      readonly status: ProviderRowStatus
    }

export interface ProviderWorkGroupRow {
  readonly kind: "provider-work-group"
  readonly id: string
  readonly summary: string
  readonly active: boolean
  readonly step: ProviderWorkEntry["kind"] | null
  readonly failures: number
  readonly entries: readonly ProviderWorkEntry[]
}

export interface ProviderTodoRow {
  readonly kind: "provider-todo"
  readonly id: string
  readonly steps: readonly TodoStep[]
  readonly status: ProviderRowStatus
}

export interface ProviderPlanRow {
  readonly kind: "provider-plan"
  readonly id: string
  readonly markdown: string
  readonly streaming: boolean
  readonly status: ProviderRowStatus
}

export interface ProviderNoticeRow {
  readonly kind: "provider-notice"
  readonly id: string
  readonly level: "info" | "warning" | "error"
  readonly message: string
  readonly status: ProviderRowStatus
}

export interface ProviderErrorRow {
  readonly kind: "provider-error"
  readonly id: string
  readonly message: string
  readonly retryLabel: string | null
  readonly status: ProviderRowStatus
}

export interface ProviderCompactionRow {
  readonly kind: "provider-compaction"
  readonly id: string
  readonly summary: string
  readonly status: ProviderRowStatus
}

export interface ProviderInterruptionRow {
  readonly kind: "provider-interruption"
  readonly id: string
  readonly message: string
  readonly status: ProviderRowStatus
}

export type ProviderRequestRow = {
  readonly kind: "provider-request"
  readonly id: string
  readonly requestId: string
  readonly status: ProviderRowStatus
} & (
  | { readonly request: "approval"; readonly item: ApprovalRequestItem }
  | { readonly request: "question"; readonly item: UserInputRequestItem }
)

export interface ProviderTurnHeaderRow {
  readonly kind: "provider-turn-header"
  readonly id: string
  readonly runId: string
  readonly label: string
  readonly since?: string | null
  readonly folds: readonly string[]
}

export interface ProviderActivityRow {
  readonly kind: "provider-activity"
  readonly id: string
}

export interface ProviderLoteRow {
  readonly kind: "provider-lote"
  readonly id: string
  readonly lote: LiveLote
}

export interface ProviderBrandRow {
  readonly kind: "provider-brand"
  readonly id: string
  readonly clientId: string
}

export interface RecreationPair {
  readonly original: string
  readonly copy: string
}

export interface ProviderRecreationRow {
  readonly kind: "provider-recreation"
  readonly id: string
  readonly clientId: string
  readonly pairs: readonly RecreationPair[]
}

export interface ProviderVideoRow {
  readonly kind: "provider-video"
  readonly id: string
  readonly clientId: string
  readonly name: string
  readonly file: PieceMediaFile
  readonly megabytes: number
  readonly latest: boolean
}

export interface ProviderHandoffRow {
  readonly kind: "provider-handoff"
  readonly id: string
  readonly from: readonly HandoffEndpoint[]
  readonly to: HandoffEndpoint
  readonly failed: boolean
  readonly status: ProviderRowStatus
}
