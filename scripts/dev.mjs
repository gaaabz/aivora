import { resolveAgentEnv, startDevStack } from "./lib/stack.mjs"

/**
 * `pnpm dev`: renderer dev server + bundled main/preload/backend + Electron.
 *
 * Logs are forwarded line by line. When Electron exits, Vite is closed and this process
 * exits with the same code, so the terminal always reflects the app's state.
 *
 * With no `AIVORA_AGENT_COMMAND` the stack takes the agent this machine already has: `opencode acp`
 * when `opencode` is on `PATH`, and the scripted ACP peer otherwise. Either way one log line names
 * which one is in use, so `pnpm dev` always says whether the composer is talking to a model or to
 * the demo. `pnpm dev` has to be usable out of the box, and without an agent pressing send had
 * nothing to answer it. The choice is made here, in the dev orchestration only — the backend's own
 * entry point still refuses with no command, so no shipped build ever starts an agent nobody named.
 */

const log = (line) => process.stdout.write(`${line}\n`)

let stack
let shuttingDown = false

async function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  try {
    await stack?.close()
  } finally {
    process.exit(code)
  }
}

process.on("SIGINT", () => {
  void shutdown(0)
})
process.on("SIGTERM", () => {
  void shutdown(0)
})

try {
  stack = await startDevStack({ log, env: resolveAgentEnv(process.env, { log }).env })
} catch (error) {
  process.stderr.write(`aivora dev: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
}

log(`aivora dev: electron main pid ${String(stack.mainPid)}`)

stack.electron.once("exit", (code, signal) => {
  log(`aivora dev: electron exited (code=${String(code)} signal=${String(signal)})`)
  void shutdown(code ?? 0)
})
