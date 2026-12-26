/**
 * Test fixture: a scripted ACP agent, spoken over newline-delimited JSON-RPC on stdio.
 *
 * It is the stand-in the specs allow for (S4: "a scripted ACP peer … exercises every session-level
 * rule"), so the harness lane is provable without an agent CLI and without a model. It implements
 * only what `docs/HARNESS-CONTRACT.md` §2 lists for a client to drive — `initialize`,
 * `session/new`, `session/prompt`, the `session/update` stream, `session/cancel` and close (stdin
 * end) — and its shapes are the ones `apps/web/src/chat/acp.ts` carries: a v2 acknowledgment for
 * the prompt, an idle `state_update` carrying `stopReason` and `usage` for the turn's end, and
 * `usage_update`'s `cost` for the session's spend.
 *
 * The script is chosen by argv[2] and says which agent the harness meets:
 *
 *  - `complete`  one turn that ends on its own,
 *  - `echo`      one turn that answers with the prompt's own text, so a test can read what
 *                arrived at the agent rather than only that something arrived; when the prompt
 *                carries blocks after the text, a second chunk answers them as JSON,
 *  - `cancel`    a turn that streams until `session/cancel` arrives, then reports it cancelled,
 *  - `runaway`   a turn that never ends, ignores `session/cancel` **and** SIGTERM, and only dies
 *                on SIGKILL: the kill switch's bound is what the harness has to be,
 *  - `die`       a peer that exits mid-turn, so the harness must report a failure and not hang,
 *  - `spend`     a turn whose canned usage crosses any declared budget,
 *  - `cached`    every turn reports a large `totalTokens` that is mostly cached context read
 *                again (`cachedReadTokens`), the way real agents report a multi-turn conversation,
 *  - `v1`        a turn reported the ACP v1 way: the stop reason and the usage travel in the
 *                response to `session/prompt`, and no idle transition is sent for it,
 *  - `v1-unreadable` the same, with a usage no client can measure,
 *  - `mute`      a peer that dies before answering `initialize`.
 *
 * Two details are deliberate:
 *  - the cancel is echoed on stderr with `fs.writeSync`, so the bytes reach the harness's pipe
 *    before the peer dies: that line is how a test proves the peer *received* `session/cancel`,
 *  - `runaway` ignores SIGTERM so that echo is not a race with its own death.
 */
import { writeSync } from "node:fs"

const SESSION_ID = "acp-peer-session"
const scripts = new Set([
  "complete",
  "echo",
  "cancel",
  "runaway",
  "die",
  "spend",
  "cached",
  "v1",
  "v1-unreadable",
  "mute",
])
const script = process.argv[2]

if (!scripts.has(script)) {
  process.stderr.write(`acp-peer: unknown script ${String(script)}\n`)
  process.exit(2)
}

/** One line, one JSON-RPC message: the framing ACP uses on stdio. */
function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function respond(id, result) {
  send({ jsonrpc: "2.0", id, result })
}

function notify(method, params) {
  send({ jsonrpc: "2.0", method, params })
}

function update(change) {
  notify("session/update", { sessionId: SESSION_ID, update: change })
}

/** Synchronous on purpose: the line must be in the pipe before a signal can end this process. */
function note(text) {
  writeSync(2, `acp-peer: ${text}\n`)
}

let chunk = 0
let streamer
let streaming = false

function startStreaming(text) {
  streaming = true
  chunk = 0
  streamer = setInterval(() => {
    chunk += 1
    update({
      sessionUpdate: "agent_message_chunk",
      messageId: "m1",
      content: { type: "text", text: `${text} ${chunk}` },
    })
    if (chunk >= 10_000) stopStreaming()
  }, 10)
}

function stopStreaming() {
  if (!streaming) return
  streaming = false
  clearInterval(streamer)
}

/** The turn is over: ACP reports that with the idle transition, not with the response. */
function idle(stopReason, usage) {
  update({
    sessionUpdate: "state_update",
    state: "idle",
    stopReason,
    ...(usage === undefined ? {} : { usage }),
  })
}

function answerPrompt(params) {
  switch (script) {
    case "echo": {
      const text = params?.prompt?.[0]?.text
      respondPrompt()
      update({ sessionUpdate: "state_update", state: "running" })
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: typeof text === "string" ? text : "(no text)" },
      })
      if (Array.isArray(params?.prompt) && params.prompt.length > 1) {
        update({
          sessionUpdate: "agent_message_chunk",
          messageId: "m2",
          content: { type: "text", text: JSON.stringify(params.prompt.slice(1)) },
        })
      }
      idle("end_turn", { totalTokens: 5, inputTokens: 4, outputTokens: 1 })
      return
    }
    case "complete":
      respondPrompt()
      update({ sessionUpdate: "state_update", state: "running" })
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: "The plan is" },
      })
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: " ready." },
      })
      idle("end_turn", { totalTokens: 120, inputTokens: 100, outputTokens: 20 })
      return
    case "cancel":
      respondPrompt()
      update({ sessionUpdate: "state_update", state: "running" })
      startStreaming("drafting")
      return
    case "runaway":
      respondPrompt()
      update({ sessionUpdate: "state_update", state: "running" })
      startStreaming("spending")
      return
    case "die":
      respondPrompt()
      update({ sessionUpdate: "state_update", state: "running" })
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: "about to fail" },
      })
      // A tick, so the writes above reach the pipe before this process is gone.
      setTimeout(() => process.exit(1), 10)
      return
    case "spend":
      respondPrompt()
      update({ sessionUpdate: "state_update", state: "running" })
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: "an expensive turn" },
      })
      update({
        sessionUpdate: "usage_update",
        used: 250_000,
        size: 200_000,
        cost: { amount: 0.42, currency: "USD" },
      })
      idle("end_turn", { totalTokens: 250_000, inputTokens: 200_000, outputTokens: 50_000 })
      return
    case "cached":
      respondPrompt()
      update({ sessionUpdate: "state_update", state: "running" })
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: "a turn over a cached context" },
      })
      idle("end_turn", {
        totalTokens: 150_000,
        inputTokens: 2_000,
        outputTokens: 1_000,
        cachedReadTokens: 147_000,
      })
      return
    case "v1":
      // ACP v1: the turn's end and what it spent are the response's, and the stream carries only
      // the agent's own chunks — no idle transition, which is a v2 shape.
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: "The plan is ready." },
      })
      respond(currentPromptId, {
        stopReason: "end_turn",
        usage: { totalTokens: 120, inputTokens: 100, outputTokens: 20 },
      })
      return
    case "v1-unreadable":
      respond(currentPromptId, { stopReason: "end_turn", usage: { totalTokens: "lots" } })
      return
    default:
      return
  }
}

function respondPrompt() {
  // ACP v2: the response acknowledges the prompt; completion is the idle transition above.
  respond(currentPromptId, {})
}

let currentPromptId

if (script === "mute") {
  // Nothing is answered, not even initialize: the harness must refuse to start and leave nothing.
  process.exit(2)
}

if (script === "runaway") {
  // Only SIGKILL ends this peer, so the cancel it echoes is not a race against its own death.
  process.on("SIGTERM", () => note("ignoring SIGTERM"))
}

process.stdin.setEncoding("utf8")

let buffer = ""

function handleRequest(id, method, params) {
  switch (method) {
    case "initialize":
      respond(id, { protocolVersion: 1, agentCapabilities: {} })
      return
    case "session/new":
      respond(id, { sessionId: SESSION_ID })
      return
    case "session/prompt":
      currentPromptId = id
      answerPrompt(params)
      return
    default:
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method ${method}` } })
  }
}

function handleNotification(method, params) {
  if (method !== "session/cancel") return
  const sessionId = params?.sessionId
  note(`session/cancel ${sessionId}`)
  if (script === "cancel") {
    stopStreaming()
    idle("cancelled")
  }
  // `runaway` keeps streaming on purpose: a cancel it obeys would prove nothing about a kill.
}

function handleLine(line) {
  if (line.trim().length === 0) return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    // A malformed line is the harness's problem to report, not this fixture's to hide.
    process.stderr.write("acp-peer: received a line that is not JSON\n")
    return
  }
  if (typeof message.method === "string") {
    if (message.id === undefined) handleNotification(message.method, message.params)
    else handleRequest(message.id, message.method, message.params)
  }
}

process.stdin.on("data", (text) => {
  buffer += text
  let newline = buffer.indexOf("\n")
  while (newline !== -1) {
    handleLine(buffer.slice(0, newline))
    buffer = buffer.slice(newline + 1)
    newline = buffer.indexOf("\n")
  }
})

// The client's close: an ACP client ends a session by ending the agent's input.
process.stdin.on("end", () => {
  stopStreaming()
  process.exit(0)
})
