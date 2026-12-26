/**
 * Test fixture: a stand-in for Electron main. It spawns the real backend entry with
 * Node, prints the child pid as one JSON line, then stays alive so the test can
 * SIGKILL it and observe the backend's parent-death watchdog.
 *
 * No IPC channel here on purpose: this fixture isolates the ppid watchdog net.
 * Readiness is taken from the backend's own stdout line, which is why the test waits
 * for it before killing the fixture (a parent killed mid-boot leaves no baseline).
 */
import { spawn } from "node:child_process"

const entry = process.argv[2]
if (entry === undefined) {
  process.stderr.write("backend-parent: missing backend entry argument\n")
  process.exit(2)
}

const child = spawn(process.execPath, [entry], {
  env: {
    ...process.env,
    AIVORA_BACKEND_TOKEN: process.env.AIVORA_BACKEND_TOKEN ?? "",
    AIVORA_ALLOWED_ORIGINS: process.env.AIVORA_ALLOWED_ORIGINS ?? '["http://127.0.0.1:5173"]',
  },
  // Deliberately no IPC channel: this fixture isolates the ppid watchdog net.
  stdio: ["ignore", "pipe", "pipe", "ignore"],
  detached: process.platform === "win32",
})

child.stdout.pipe(process.stdout)
child.stderr.pipe(process.stderr)

process.stdout.write(`${JSON.stringify({ backendPid: child.pid })}\n`)

// Keep the parent alive until the test kills it.
setInterval(() => {}, 1_000)
