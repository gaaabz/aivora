import {
  isKnownSessionUpdate,
  type NoticeUpdate,
  type PlanUpdate,
  type SessionUpdateNotification,
  type StateUpdate,
  type TerminalOutputChunkUpdate,
  type TerminalUpdate,
  type TextContentBlock,
  type ToolCallContent,
  type ToolCallStartUpdate,
  type ToolCallStatus,
  type ToolCallUpdateUpdate,
} from "../acp"
import type {
  AssistantMessageRow,
  ChatRow,
  CommandRow,
  FileChange,
  MessageState,
  ReasoningRow,
  ToolCallRow,
  WorkState,
} from "./rows"

/**
 * The translation from ACP `session/update` notifications to the rows the timeline draws.
 *
 * Pure and total: same notifications in, same rows out — no React, no timers, no store, no
 * protocol codecs, no I/O. The fixture is just one source of these notifications, so M4 changes
 * where they come from, not how rows are derived.
 *
 * The rules, in one place:
 * - Chunks of one `messageId` coalesce into one row, in the order they arrive; a chunk for a new
 *   `messageId` ends the message that was streaming before it.
 * - A `tool_call` start creates the entry and every later `tool_call_update` for that
 *   `toolCallId` lands on it, never beside it. ACP's v2 draft makes that update an upsert and drops
 *   the separate start, so an update that finds no entry creates it: the call is drawn from the
 *   first frame that names it, whichever dialect sent it.
 * - A terminal is one row: the first `terminal_update` announces the command, the output chunks
 *   append to it, and `exitStatus` ends it.
 * - A plan update for a known `planId` replaces that plan's entries in place, which is what the
 *   protocol says a plan update means.
 * - The `idle` transition ends every message still streaming and is where a failed prompt shows
 *   up as an error row.
 * - An update type this milestone does not know is ignored, per ACP's catch-all.
 */

export interface TimelineState {
  readonly rows: readonly ChatRow[]
}

export const EMPTY_TIMELINE: TimelineState = { rows: [] }

/** The row model for a whole session. */
export function reduceTimeline(
  notifications: readonly SessionUpdateNotification[],
): readonly ChatRow[] {
  return notifications.reduce<TimelineState>(applySessionUpdate, EMPTY_TIMELINE).rows
}

/**
 * The end of the stream: nothing is arriving any more, so a message still receiving chunks ends
 * here. The `idle` transition already does this for a turn that stopped cleanly, and the fixture's
 * last answer is closed by its own `idle`; M4's live stream can end without one (a peer that exits,
 * a session closed mid-turn), and its terminal `session.end` frame is not a `session/update` this
 * reducer ever sees. That frame is the one live shape the reducer needed, and this is the whole of
 * the extension: it closes the rows, it invents none.
 */
export function endTimeline(state: TimelineState): TimelineState {
  return closeStreamingMessages(state)
}

/** One notification, applied. Exported so M4 can feed a live stream through the same rules. */
export function applySessionUpdate(
  state: TimelineState,
  notification: SessionUpdateNotification,
): TimelineState {
  const { update } = notification.params
  if (!isKnownSessionUpdate(update)) return state
  switch (update.sessionUpdate) {
    case "user_message_chunk":
      return appendUserText(state, update.messageId ?? null, update.content.text)
    case "agent_message_chunk":
      return appendMessageText(
        state,
        "assistant-message",
        update.messageId ?? null,
        update.content.text,
      )
    case "agent_message":
      return upsertMessage(state, "assistant-message", update)
    case "agent_thought_chunk":
      return appendMessageText(state, "reasoning", update.messageId ?? null, update.content.text)
    case "agent_thought":
      return upsertMessage(state, "reasoning", update)
    case "tool_call":
      return startToolCall(state, update)
    case "tool_call_update":
      return updateToolCall(state, update)
    case "terminal_update":
      return applyTerminalUpdate(state, update)
    case "terminal_output_chunk":
      return appendTerminalOutput(state, update)
    case "plan_update":
      return replacePlan(state, update)
    case "notice":
      return appendNotice(state, update)
    case "state_update":
      return applyStateUpdate(state, update)
  }
}

// -- row plumbing ---------------------------------------------------------------------------

function appendRow(state: TimelineState, row: ChatRow): TimelineState {
  return { rows: [...state.rows, row] }
}

/** Replaces the row with the same `id` where it stands, or appends it when it is new. */
function replaceRow(state: TimelineState, row: ChatRow): TimelineState {
  const index = state.rows.findIndex((existing) => existing.id === row.id)
  if (index === -1) return appendRow(state, row)
  return { rows: state.rows.map((existing, at) => (at === index ? row : existing)) }
}

function countRows(rows: readonly ChatRow[], kind: ChatRow["kind"]): number {
  return rows.filter((row) => row.kind === kind).length
}

// -- messages -------------------------------------------------------------------------------

type MessageKind = "assistant-message" | "reasoning"
type MessageRow = AssistantMessageRow | ReasoningRow

function createMessageRow(
  kind: MessageKind,
  id: string,
  text: string,
  state: MessageState,
): MessageRow {
  return kind === "assistant-message"
    ? { kind: "assistant-message", id, text, state }
    : { kind: "reasoning", id, text, state }
}

function isStreamingMessage(row: ChatRow): row is MessageRow {
  return (row.kind === "assistant-message" || row.kind === "reasoning") && row.state === "streaming"
}

function completeMessage(row: MessageRow): MessageRow {
  return createMessageRow(row.kind, row.id, row.text, "complete")
}

/**
 * Ends the messages of `kind` that are still streaming — all of them when `kind` is omitted. The
 * `idle` transition ends the whole turn; a new `messageId` ends only its own kind, because an
 * agent may keep reasoning while the answer it already sent stays on screen.
 */
function closeStreamingMessages(state: TimelineState, kind?: MessageKind): TimelineState {
  const rows = state.rows.map((row) => {
    if (!isStreamingMessage(row)) return row
    if (kind !== undefined && row.kind !== kind) return row
    return completeMessage(row)
  })
  return { rows }
}

function findStreamingMessage(rows: readonly ChatRow[], kind: MessageKind): MessageRow | undefined {
  return rows.findLast((row): row is MessageRow => row.kind === kind && row.state === "streaming")
}

function findMessage(rows: readonly ChatRow[], id: string): MessageRow | undefined {
  return rows.find(
    (row): row is MessageRow =>
      row.id === id && (row.kind === "assistant-message" || row.kind === "reasoning"),
  )
}

/**
 * ACP v1 lets a chunk omit `messageId`; the v2 draft requires it. When it is missing, the chunk
 * belongs to the message that is already streaming. With nothing open there is nothing to place
 * it on, so it is dropped rather than invented.
 */
function appendMessageText(
  state: TimelineState,
  kind: MessageKind,
  messageId: string | null,
  text: string,
): TimelineState {
  const open = findStreamingMessage(state.rows, kind)
  const id = messageId === null ? open?.id : `${kind}:${messageId}`
  if (id === undefined) return state

  const base = open === undefined || open.id === id ? state : closeStreamingMessages(state, kind)
  const existing = findMessage(base.rows, id)
  if (existing === undefined) return appendRow(base, createMessageRow(kind, id, text, "streaming"))
  return replaceRow(
    base,
    createMessageRow(existing.kind, existing.id, existing.text + text, existing.state),
  )
}

/** A whole message: its content replaces the chunks and the message ends with it. */
function upsertMessage(
  state: TimelineState,
  kind: MessageKind,
  update: { readonly messageId: string; readonly content?: readonly TextContentBlock[] | null },
): TimelineState {
  const id = `${kind}:${update.messageId}`
  const open = findStreamingMessage(state.rows, kind)
  const base = open === undefined || open.id === id ? state : closeStreamingMessages(state, kind)
  const existing = findMessage(base.rows, id)
  const content = update.content ?? null

  if (content !== null) {
    const text = content.map((block) => block.text).join("")
    return replaceRow(base, createMessageRow(kind, id, text, "complete"))
  }
  if (existing === undefined) return base
  return replaceRow(base, completeMessage(existing))
}

function appendUserText(
  state: TimelineState,
  messageId: string | null,
  text: string,
): TimelineState {
  // A user message never streams, so a chunk with no `messageId` has no open message to join.
  if (messageId === null) return state

  const id = `user-message:${messageId}`
  const existing = state.rows.find(
    (row): row is Extract<ChatRow, { kind: "user-message" }> =>
      row.id === id && row.kind === "user-message",
  )
  if (existing === undefined) return appendRow(state, { kind: "user-message", id, text })
  return replaceRow(state, { ...existing, text: existing.text + text })
}

// -- tool calls -----------------------------------------------------------------------------

const WORK_STATE_BY_STATUS: Record<ToolCallStatus, WorkState> = {
  pending: "started",
  in_progress: "updated",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
}

function toolOutput(content: readonly ToolCallContent[] | null): string | null {
  if (content === null) return null
  const texts = content.flatMap((item) => (item.type === "content" ? [item.content.text] : []))
  return texts.length === 0 ? null : texts.join("\n")
}

function countPatchLines(patch: string | null): { additions: number; deletions: number } {
  if (patch === null) return { additions: 0, deletions: 0 }

  let additions = 0
  let deletions = 0
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue
    if (line.startsWith("+")) additions += 1
    else if (line.startsWith("-")) deletions += 1
  }
  return { additions, deletions }
}

function fileChangeOf(content: readonly ToolCallContent[] | null): FileChange | null {
  if (content === null) return null

  for (const item of content) {
    if (item.type !== "diff") continue
    const [change] = item.changes
    if (change === undefined) continue
    const patch = item.patch?.format === "git_patch" ? item.patch.text : null
    return { path: change.path, ...countPatchLines(patch), patch }
  }
  return null
}

function findToolCall(rows: readonly ChatRow[], id: string): ToolCallRow | undefined {
  return rows.find((row): row is ToolCallRow => row.id === id && row.kind === "tool-call")
}

function startToolCall(state: TimelineState, update: ToolCallStartUpdate): TimelineState {
  return replaceRow(state, {
    kind: "tool-call",
    id: `tool-call:${update.toolCallId}`,
    toolCallId: update.toolCallId,
    title: update.title,
    toolKind: update.kind ?? null,
    state: update.status === undefined ? "started" : WORK_STATE_BY_STATUS[update.status],
    output: toolOutput(update.content ?? null),
    fileChange: fileChangeOf(update.content ?? null),
  })
}

function updateToolCall(state: TimelineState, update: ToolCallUpdateUpdate): TimelineState {
  const existing = findToolCall(state.rows, `tool-call:${update.toolCallId}`)
  const content = update.content ?? null
  const status = update.status ?? null

  // ACP v2's draft made this update an upsert and dropped the separate start, so the first frame a
  // v2 peer sends for a call is the update itself. Drawing nothing for it would leave the whole call
  // invisible — the row that says the turn is working — so an update with no entry creates the entry
  // where a start would have, and every later update lands on it.
  if (existing === undefined) {
    return replaceRow(state, {
      kind: "tool-call",
      id: `tool-call:${update.toolCallId}`,
      toolCallId: update.toolCallId,
      // The call's own name, or the id the peer gave it: a row needs a title, and inventing words
      // for a call whose title has not arrived would be a guess on screen.
      title: update.title ?? update.toolCallId,
      toolKind: update.kind ?? null,
      state: status === null ? "started" : WORK_STATE_BY_STATUS[status],
      output: toolOutput(content),
      fileChange: fileChangeOf(content),
    })
  }

  return replaceRow(state, {
    ...existing,
    title: update.title ?? existing.title,
    toolKind: update.kind ?? existing.toolKind,
    state:
      status === null
        ? existing.state === "started"
          ? "updated"
          : existing.state
        : WORK_STATE_BY_STATUS[status],
    output: toolOutput(content) ?? existing.output,
    fileChange: fileChangeOf(content) ?? existing.fileChange,
  })
}

// -- commands -------------------------------------------------------------------------------

/** ACP carries terminal bytes as base64 (`contentEncoding: "base64"` in the schema). */
function decodeTerminalBytes(data: string): string {
  return atob(data)
}

function findCommand(rows: readonly ChatRow[], id: string): CommandRow | undefined {
  return rows.find((row): row is CommandRow => row.id === id && row.kind === "command")
}

function applyTerminalUpdate(state: TimelineState, update: TerminalUpdate): TimelineState {
  const id = `command:${update.terminalId}`
  const existing = findCommand(state.rows, id)
  const exit = update.exitStatus ?? null

  return replaceRow(state, {
    kind: "command",
    id,
    terminalId: update.terminalId,
    command: update.command,
    cwd: update.cwd ?? existing?.cwd ?? null,
    output:
      update.output == null ? (existing?.output ?? "") : decodeTerminalBytes(update.output.data),
    exitCode: exit === null ? (existing?.exitCode ?? null) : (exit.exitCode ?? null),
    signal: exit === null ? (existing?.signal ?? null) : (exit.signal ?? null),
    state: exit === null ? (existing?.state ?? "started") : "completed",
  })
}

function appendTerminalOutput(
  state: TimelineState,
  update: TerminalOutputChunkUpdate,
): TimelineState {
  const existing = findCommand(state.rows, `command:${update.terminalId}`)
  // Bytes for a terminal this session never announced: there is no row to append them to.
  if (existing === undefined) return state

  return replaceRow(state, {
    ...existing,
    output: existing.output + decodeTerminalBytes(update.data),
    state: existing.state === "completed" ? "completed" : "updated",
  })
}

// -- plans, notices and the turn's end ------------------------------------------------------

function replacePlan(state: TimelineState, update: PlanUpdate): TimelineState {
  return replaceRow(state, {
    kind: "plan",
    id: `plan:${update.plan.planId}`,
    planId: update.plan.planId,
    entries: update.plan.entries.map((entry) => ({
      content: entry.content,
      priority: entry.priority,
      status: entry.status,
    })),
  })
}

function appendNotice(state: TimelineState, update: NoticeUpdate): TimelineState {
  return appendRow(state, {
    kind: "notice",
    id: `notice:${countRows(state.rows, "notice")}`,
    severity: update.severity,
    title: update.title,
    description: update.description ?? null,
  })
}

function applyStateUpdate(state: TimelineState, update: StateUpdate): TimelineState {
  // `running` and `requires_action` carry no row of their own.
  if (update.state !== "idle") return state

  const closed = closeStreamingMessages(state)
  const error = update.error ?? null
  if (error === null) return closed
  return appendRow(closed, {
    kind: "error",
    id: `error:${countRows(closed.rows, "error")}`,
    code: error.code,
    message: error.message,
  })
}
