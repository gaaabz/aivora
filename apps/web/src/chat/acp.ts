/**
 * The `session/update` shapes M3 carries, mirrored structurally from the ACP schema.
 *
 * Read from t3code's `packages/effect-acp`: `src/_generated/schema.gen.ts` (v2 draft) and
 * `src/_generated/schema-v1.gen.ts` (v1), plus the wire envelope `src/protocol.test.ts` asserts —
 * `{"jsonrpc":"2.0","method":"session/update","params":{sessionId,update}}`, a notification, so
 * no `id`. Field names, nesting and literal values are the schema's, not a projection of ours.
 *
 * The unions here are the subset this milestone's fixture carries and the row model understands.
 * Where a member is left out, the comment says which one, so nothing is dropped silently. Aivora
 * does not depend on the `effect-acp` package: these are plain structural types, not its codecs.
 */

/** A JSON-RPC 2.0 notification envelope for `session/update` (agent → client). */
export interface SessionUpdateNotification {
  readonly jsonrpc: "2.0"
  readonly method: "session/update"
  readonly params: {
    readonly sessionId: string
    readonly update: IncomingSessionUpdate
  }
}

/**
 * ACP's `ContentBlock` also has `image`, `audio`, `resource_link` and `resource`. The M3 rows
 * draw text, so the fixture only carries text blocks and the model only types the one it draws.
 */
export interface TextContentBlock {
  readonly type: "text"
  readonly text: string
}

/** ACP `ToolCallStatus`. The schema also allows future values; the fixture and rows use these. */
export type ToolCallStatus = "pending" | "in_progress" | "completed" | "failed" | "cancelled"

/** ACP `ToolKind`, used only as a label on the row. */
export type ToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "switch_mode"
  | "other"

/** ACP `ToolCallLocation`: a file the tool call touches, which is how a client follows along. */
export interface ToolCallLocation {
  readonly path: string
  readonly line?: number | null
}

/**
 * ACP `DiffChange`. Every operation names the resulting `path`; `move` and `copy` also carry
 * `oldPath`, which the row model does not show (the fixture modifies one file).
 */
export interface DiffChange {
  readonly operation: "add" | "delete" | "modify" | "move" | "copy"
  readonly path: string
  readonly oldPath?: string
  readonly fileType?: "text" | "binary" | null
  readonly mimeType?: string | null
}

/** ACP `DiffPatch`: `git_patch` is the only format the spec defines, `text` is the patch itself. */
export interface DiffPatch {
  readonly format: string
  readonly text: string
}

/**
 * ACP `ToolCallContent`. The schema also has a `terminal` item that points at a terminal id; the
 * fixture never sends one, because a command in this fixture is an agent-owned terminal reported
 * by `terminal_update`, which is the shape the row model follows.
 */
export type ToolCallContent =
  | { readonly type: "content"; readonly content: TextContentBlock }
  | {
      readonly type: "diff"
      readonly changes: readonly DiffChange[]
      readonly patch?: DiffPatch | null
    }

/** ACP `TerminalOutput`: base64 bytes (the schema marks them `contentEncoding: "base64"`). */
export interface TerminalOutput {
  readonly data: string
}

/** ACP `TerminalExitStatus`: `exitCode` and `signal` are each optional and null means unknown. */
export interface TerminalExitStatus {
  readonly exitCode?: number | null
  readonly signal?: string | null
}

/** ACP `PlanEntry`. */
export interface PlanEntry {
  readonly content: string
  readonly priority: "high" | "medium" | "low"
  readonly status: "pending" | "in_progress" | "completed" | "cancelled"
}

/** ACP `StopReason`, reported by the idle transition. */
export type StopReason = "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled"

/** ACP `Error`, the JSON-RPC error object a failed prompt is reported with. */
export interface ProtocolError {
  readonly code: number
  readonly message: string
  readonly data?: unknown
}

/** A streamed text chunk of a user message (`user_message_chunk`). */
export interface UserMessageChunkUpdate {
  readonly sessionUpdate: "user_message_chunk"
  readonly messageId?: string | null
  readonly content: TextContentBlock
}

/** A streamed text chunk of an agent message (`agent_message_chunk`). */
export interface AgentMessageChunkUpdate {
  readonly sessionUpdate: "agent_message_chunk"
  readonly messageId?: string | null
  readonly content: TextContentBlock
}

/**
 * A whole agent message (`agent_message`). Its `content` replaces whatever the chunks of the same
 * `messageId` assembled, and receiving one ends that message. The mirror `user_message` upsert is
 * not modelled: a user message never streams, and the prompt arrives as a chunk here.
 */
export interface AgentMessageUpdate {
  readonly sessionUpdate: "agent_message"
  readonly messageId: string
  readonly content?: readonly TextContentBlock[] | null
}

/** A streamed chunk of agent reasoning (`agent_thought_chunk`). */
export interface AgentThoughtChunkUpdate {
  readonly sessionUpdate: "agent_thought_chunk"
  readonly messageId?: string | null
  readonly content: TextContentBlock
}

/** A whole agent thought (`agent_thought`), the reasoning mirror of `agent_message`. */
export interface AgentThoughtUpdate {
  readonly sessionUpdate: "agent_thought"
  readonly messageId: string
  readonly content?: readonly TextContentBlock[] | null
}

/**
 * The start of a tool call (`tool_call`, ACP v1). The v2 draft folded the start into the
 * `tool_call_update` upsert, so a v2 agent emits that alone; t3code's compat layer decodes both,
 * and the fixture uses the explicit v1 start because a start is what "the entry its update lands
 * on" means.
 */
export interface ToolCallStartUpdate {
  readonly sessionUpdate: "tool_call"
  readonly toolCallId: string
  readonly title: string
  readonly kind?: ToolKind | null
  readonly status?: ToolCallStatus
  readonly content?: readonly ToolCallContent[] | null
  readonly locations?: readonly ToolCallLocation[] | null
}

/** A progress or completion report for a tool call (`tool_call_update`). */
export interface ToolCallUpdateUpdate {
  readonly sessionUpdate: "tool_call_update"
  readonly toolCallId: string
  readonly title?: string | null
  readonly kind?: ToolKind | null
  readonly status?: ToolCallStatus | null
  readonly content?: readonly ToolCallContent[] | null
  readonly locations?: readonly ToolCallLocation[] | null
}

/**
 * An upsert of an agent-owned terminal (`terminal_update`). Only `terminalId` is required by the
 * schema; the fixture always announces the command first, so the row model requires it too.
 */
export interface TerminalUpdate {
  readonly sessionUpdate: "terminal_update"
  readonly terminalId: string
  readonly command: string
  readonly cwd?: string | null
  readonly output?: TerminalOutput | null
  readonly exitStatus?: TerminalExitStatus | null
}

/** Bytes appended to a terminal's output (`terminal_output_chunk`), base64 like `TerminalOutput`. */
export interface TerminalOutputChunkUpdate {
  readonly sessionUpdate: "terminal_output_chunk"
  readonly terminalId: string
  readonly data: string
}

/**
 * A content update for a plan (`plan_update`). The v1 flat `plan` update is not modelled: the
 * fixture sends the v2 draft's identified plan, which is also the shape t3code's mock peer emits.
 * Only the `items` form is carried; the `file` and `markdown` forms are out of scope.
 */
export interface PlanUpdate {
  readonly sessionUpdate: "plan_update"
  readonly plan: {
    readonly type: "items"
    readonly planId: string
    readonly entries: readonly PlanEntry[]
  }
}

/**
 * A session notice. Notices postdate the pinned v1.21 and v2 alpha.3 schemas, so t3code's client
 * decodes them by hand (`packages/effect-acp/src/client.ts`, `decodeNoticeUpdate`); this is the
 * shape asserted there. `severity` is an open string: the spec's set is not pinned.
 */
export interface NoticeUpdate {
  readonly sessionUpdate: "notice"
  readonly severity: string
  readonly title: string
  readonly description?: string | null
}

/**
 * The session's own state (`state_update`). `running` and `requires_action` carry no row; the
 * `idle` transition is what ends an open message, and it is also where a v2 agent reports a
 * failed prompt (`error`), which is the only session-level error the protocol has.
 */
export type StateUpdate =
  | { readonly sessionUpdate: "state_update"; readonly state: "running" }
  | {
      readonly sessionUpdate: "state_update"
      readonly state: "idle"
      readonly stopReason?: StopReason | null
      readonly error?: ProtocolError | null
    }
  | { readonly sessionUpdate: "state_update"; readonly state: "requires_action" }

/** A `session/update` variant this milestone knows and derives rows from. */
export type SessionUpdate =
  | UserMessageChunkUpdate
  | AgentMessageChunkUpdate
  | AgentMessageUpdate
  | AgentThoughtChunkUpdate
  | AgentThoughtUpdate
  | ToolCallStartUpdate
  | ToolCallUpdateUpdate
  | TerminalUpdate
  | TerminalOutputChunkUpdate
  | PlanUpdate
  | NoticeUpdate
  | StateUpdate

/**
 * An update type a newer agent may send. ACP defines exactly this catch-all: "receivers that do
 * not understand this update type should ... otherwise ignore it", which is what the reducer
 * does. Only the discriminant is typed, so an unknown payload stays unknown.
 */
export interface UnsupportedSessionUpdate {
  readonly sessionUpdate: string
}

/** Everything a `session/update` notification can carry, known or not. */
export type IncomingSessionUpdate = SessionUpdate | UnsupportedSessionUpdate

const KNOWN_SESSION_UPDATES: ReadonlySet<string> = new Set([
  "user_message_chunk",
  "agent_message_chunk",
  "agent_message",
  "agent_thought_chunk",
  "agent_thought",
  "tool_call",
  "tool_call_update",
  "terminal_update",
  "terminal_output_chunk",
  "plan_update",
  "notice",
  "state_update",
])

/**
 * Narrows an incoming update to the variants the row model derives. The discriminant is a plain
 * `string` on the catch-all below, so TypeScript cannot narrow the union on its own; one guard
 * here keeps the reducer's `switch` discriminated and exhaustive.
 */
export function isKnownSessionUpdate(update: IncomingSessionUpdate): update is SessionUpdate {
  return KNOWN_SESSION_UPDATES.has(update.sessionUpdate)
}
