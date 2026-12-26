import { type ChildProcess, spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { type AcpTransport, createStdioTransport } from "../../src/acp-transport.ts"
import { sleep } from "./liveness.ts"

/**
 * The scripted ACP peer as a test drives it: a real child process (the suite already spawns the
 * backend this way), a transport over its stdio, and its own stderr as the peer's record of what
 * it saw.
 *
 * Nothing here reaches into the transport's internals: a test reads the peer's output and the
 * session's public surface, which is exactly what an operator could read.
 */

const PEER_FIXTURE = fileURLToPath(new URL("../fixtures/acp-peer.mjs", import.meta.url))

/** Which agent the fixture plays; `fixtures/acp-peer.mjs` documents each one. */
export type PeerScript =
  | "complete"
  | "echo"
  | "cancel"
  | "runaway"
  | "die"
  | "spend"
  | "cached"
  | "v1"
  | "v1-unreadable"
  | "mute"

export interface ScriptedPeer {
  readonly child: ChildProcess
  /** The pid the test watches for a real death (`./liveness.ts`). */
  readonly pid: number
  readonly transport: AcpTransport
  /** Everything the peer wrote to stderr so far: its own record of the wire it saw. */
  stderr(): string
  /** Safety net for a test that failed before a session could end the peer. */
  stop(): void
}

export function scriptedPeer(script: PeerScript): ScriptedPeer {
  const child = spawn(process.execPath, [PEER_FIXTURE, script], {
    stdio: ["pipe", "pipe", "pipe"],
  })
  const pid = child.pid
  if (pid === undefined) throw new Error("the scripted peer did not start")

  let stderr = ""
  child.stderr?.setEncoding("utf8")
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk
  })

  return {
    child,
    pid,
    transport: createStdioTransport(child),
    stderr: () => stderr,
    stop: () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    },
  }
}

/**
 * Polls a real condition until it holds, and fails loudly when it never does. A fixed sleep is
 * never the reason a test passes: the deadline only bounds how long the wait may last.
 */
export async function waitFor(
  what: string,
  condition: () => boolean,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (condition()) return
    await sleep(10)
  }
  throw new Error(`never saw ${what} within ${timeoutMs}ms`)
}
