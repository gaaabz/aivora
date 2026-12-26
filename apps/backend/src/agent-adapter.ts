import { type ChildProcess, spawn } from "node:child_process"
import type { SessionBudget, SessionRefusal } from "@aivora/contracts"
import { type AcpTransport, createStdioTransport } from "./acp-transport.ts"
import { type AgentSession, startAgentSession } from "./agent-session.ts"
import type { AuditLog } from "./audit-log.ts"
import { AGENT_COMMAND_ENV, type AgentCommand } from "./env.ts"
import { cliEnvironment } from "./providers/probe-cli.ts"

/**
 * The live adapter: the ACP peer a launch spawns from its own configuration (M4).
 *
 * `acp-transport.ts` speaks ACP over a child's stdio and `agent-session.ts` owns the lifecycle;
 * neither of them starts anything. This file is the one place a process is created, and it is
 * deliberately ignorant of *what* it started: it takes a command and its arguments from the
 * environment contract, spawns them with piped stdio, and hands the result to the same
 * `startAgentSession` call every other driver uses. Nothing here inspects the command's name, its
 * output, or whether it is the scripted peer the suite spawns or a real agent CLI — a real CLI and
 * `apps/backend/test/fixtures/acp-peer.mjs` travel the identical path, which is what makes the
 * fixture's evidence evidence about the product.
 *
 * Three properties are worth naming, because each one is a way an adapter goes wrong:
 *
 *  - **A command that cannot start is a refusal, not a crash.** `spawn` reports a missing binary
 *    asynchronously; it is awaited here and answered as a `SessionRefusal` naming the field the
 *    owner has to fix, so a launch with a mistyped command fails legibly instead of with an
 *    unhandled `error` event.
 *  - **Nothing leaks when the start fails.** `startAgentSession` terminates the peer it was given
 *    when initialize or session/new does not answer, so a refusal here leaves no process behind.
 *  - **The peer's own words are kept, bounded.** A real CLI writes its diagnostics to stderr; that
 *    stream is this adapter's to drain (the transport owns stdout), so it is captured up to a fixed
 *    cap and readable through `stderr()` — never interpreted, never forwarded into the event
 *    stream, which §2 reserves for ACP notifications.
 */

/**
 * §7 `session.start`'s adapter for a configured command. It is a fact about the driver — an ACP
 * peer reached over stdio, spawned by this process — not about which CLI answered.
 */
export const STDIO_ADAPTER = "acp-stdio"

/** How much of the peer's stderr is kept. Diagnostics, bounded: never an unbounded buffer. */
const STDERR_LIMIT_BYTES = 8 * 1024

export interface AgentCommandSessionOptions {
  /** The ACP-speaking CLI to spawn, exactly as the environment contract declared it. */
  readonly command: AgentCommand
  /** The append-only audit the session's records land in (§7). */
  readonly audit: AuditLog
  /** §7 `session.start`'s agent id, e.g. `aivora.director.agency`. */
  readonly agentId: string
  /** §7 `session.start`'s adapter: which driver reached the agent. */
  readonly adapter: string
  /** §3: the capability ids this session is granted, recorded as §7's `grants`. */
  readonly grants: readonly string[]
  /** §8: declared before the session starts and enforced per turn. */
  readonly budget: SessionBudget
  /** The workspace root handed to `session/new` (§3: nothing above the granted roots). */
  readonly cwd?: string
  readonly lifecycleTimeoutMs?: number
  readonly cancelTimeoutMs?: number
  readonly terminateGraceMs?: number
}

/**
 * A session over a spawned peer, or the refusal that says why there is none. The pid and the
 * stderr reader are the two things only the adapter can report about the process it created: a
 * liveness check and the peer's own diagnostics, neither of which the session layer has.
 *
 * The stderr reader is on the refusal too: a real CLI that will not start usually says why on its
 * own stderr ("not authenticated", an unimplemented method, a protocol version it refuses), and a
 * refusal that dropped those words would leave the operator with a code and no cause.
 */
export type AgentCommandSessionStart =
  | {
      readonly ok: true
      readonly session: AgentSession
      readonly pid: number | undefined
      readonly stderr: () => string
    }
  | { readonly ok: false; readonly refusal: SessionRefusal; readonly stderr: () => string }

/** Reads a child's stderr into a bounded buffer, and answers what it holds so far. */
function captureStderr(child: ChildProcess): () => string {
  let text = ""
  child.stderr?.setEncoding("utf8")
  child.stderr?.on("data", (chunk: string) => {
    if (text.length >= STDERR_LIMIT_BYTES) return
    text += chunk.slice(0, STDERR_LIMIT_BYTES - text.length)
  })
  return () => text
}

/** Why the process could not be created, said the way an operator fixes it: the field's name. */
function spawnRefusal(error: unknown): SessionRefusal {
  const message = error instanceof Error ? error.message : String(error)
  return {
    code: "peer_closed",
    message: `${AGENT_COMMAND_ENV} could not be started: ${message}`,
  }
}

/**
 * Spawns one peer and answers its child. Both plain spawn failures (no such executable, no
 * permission) and a spawn that succeeded are settled through the same two events, so this await
 * ends either way instead of leaving a listener attached to a process that never starts.
 */
function spawnPeer(command: AgentCommand): Promise<ChildProcess> {
  const child = spawn(command.command, [...command.args], {
    env: cliEnvironment(process.env),
    stdio: ["pipe", "pipe", "pipe"],
  })
  return new Promise<ChildProcess>((resolve, reject) => {
    child.once("spawn", () => {
      child.removeListener("error", reject)
      // A pipe that breaks after a successful spawn is the session's failure to report, not an
      // unhandled event on this process; keep one listener so Node does not throw.
      child.on("error", () => undefined)
      resolve(child)
    })
    child.once("error", reject)
  })
}

/**
 * Starts the session a configured command answers for: spawn, speak the lifecycle, and hand back
 * the peer the HTTP surface and the event stream already serve.
 */
export async function startAgentSessionFromCommand(
  options: AgentCommandSessionOptions,
): Promise<AgentCommandSessionStart> {
  let child: ChildProcess
  try {
    child = await spawnPeer(options.command)
  } catch (error) {
    // No process was created, so there were no words to keep.
    return { ok: false, refusal: spawnRefusal(error), stderr: () => "" }
  }

  const stderr = captureStderr(child)
  let transport: AcpTransport
  try {
    transport = createStdioTransport(child)
  } catch (error) {
    // A child spawned without both pipes is a harness defect; end the process it left and say so.
    child.kill("SIGKILL")
    return { ok: false, refusal: spawnRefusal(error), stderr }
  }

  const opened = await startAgentSession({
    audit: options.audit,
    transport,
    agentId: options.agentId,
    adapter: options.adapter,
    grants: options.grants,
    budget: options.budget,
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.lifecycleTimeoutMs === undefined
      ? {}
      : { lifecycleTimeoutMs: options.lifecycleTimeoutMs }),
    ...(options.cancelTimeoutMs === undefined ? {} : { cancelTimeoutMs: options.cancelTimeoutMs }),
    ...(options.terminateGraceMs === undefined
      ? {}
      : { terminateGraceMs: options.terminateGraceMs }),
  })
  // A refused start ends the peer inside `startAgentSession`; the pid is reported only when a
  // session exists, so nothing here hands out a process the caller could still reach.
  if (!opened.ok) return { ok: false, refusal: opened.refusal, stderr }
  return { ok: true, session: opened.session, pid: child.pid, stderr }
}
