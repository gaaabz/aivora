/**
 * The row model: what a session draws, and the pure derivation from ACP `session/update`
 * notifications to it. Nothing here imports React, the store, the RPC client or `@t3tools/*` — M4
 * changes where notifications come from, not how rows are derived.
 */

export { applySessionUpdate, EMPTY_TIMELINE, reduceTimeline, type TimelineState } from "./reduce"
export type {
  AssistantMessageRow,
  ChatRow,
  CommandRow,
  ErrorRow,
  FileChange,
  MessageState,
  NoticeRow,
  PlanEntryRow,
  PlanRow,
  ReasoningRow,
  ToolCallRow,
  UserMessageRow,
  WorkState,
} from "./rows"
