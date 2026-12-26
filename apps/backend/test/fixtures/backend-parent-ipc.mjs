/**
 * Test fixture: a stand-in for Electron main that holds a fork IPC channel open and silent.
 *
 * It spawns the real backend entry the way `apps/desktop/src/backend.ts` does — with an IPC
 * channel — prints the child pid as one JSON line, then stays alive and never calls
 * `child.send`. The channel is therefore open the whole time and completely quiet, so when the
 * test SIGKILLs this process the only thing that can end the backend is the `disconnect` event
 * the OS fires when the pipe closes. `backend-parent.mjs` is the no-channel counterpart: that
 * one isolates the ppid watchdog, this one isolates `disconnect`.
 *
 * stdio 1 and 2 are inherited rather than piped through: the backend's shutdown line is written
 * *after* this process is dead, so a relay here would die with the pipe and swallow it. Inheriting
 * the descriptors hands the test's own pipes to the backend, and readiness is still taken from the
 * backend's own stdout line.
 */
import { spawn } from "node:child_process"

const entry = process.argv[2]
if (entry === undefined) {
  process.stderr.write("backend-parent-ipc: missing backend entry argument\n")
  process.exit(2)
}

const child = spawn(process.execPath, [entry], {
  env: {
    ...process.env,
    AIVORA_BACKEND_TOKEN: process.env.AIVORA_BACKEND_TOKEN ?? "",
    AIVORA_ALLOWED_ORIGINS: process.env.AIVORA_ALLOWED_ORIGINS ?? '["http://127.0.0.1:5173"]',
  },
  // A real channel, inherited output descriptors: the backend survives this process's own fds.
  // Nothing is ever sent over the channel, on purpose.
  stdio: ["ignore", "inherit", "inherit", "ipc"],
  detached: process.platform === "win32",
})

process.stdout.write(`${JSON.stringify({ backendPid: child.pid })}\n`)

// Keep the parent alive until the test kills it.
setInterval(() => {}, 1_000)
