/**
 * Test fixture: a stand-in for Electron main that only does what quitting does.
 *
 * It starts the supervisor against a child the test can trust to ignore SIGTERM, prints
 * the child it supervises, then stops it and reports what it saw. A `stop()` that returns
 * before the child is gone makes this process report `childStillServing: true`: a host
 * that quits on that signal would leave, and the escalation it scheduled would never run
 * because Electron tears its loop down at quit instead of waiting for child handles.
 */
import { connect } from "node:net"
import { startBackend } from "../../src/backend.ts"

const entry = process.argv[2]
if (entry === undefined) {
  process.stderr.write("stop-runner: missing backend entry argument\n")
  process.exit(2)
}

function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1")
    socket.once("connect", () => {
      socket.destroy()
      resolve(true)
    })
    socket.once("error", () => {
      socket.destroy()
      resolve(false)
    })
  })
}

const handle = await startBackend({
  entry,
  token: "stop-runner-token-8c17d2",
  allowedOrigins: ["http://127.0.0.1:5173"],
  startupTimeoutMs: 15_000,
})

process.stdout.write(`${JSON.stringify({ ready: true, pid: handle.pid, port: handle.port })}\n`)

const startedAt = Date.now()
await handle.stop()
const elapsedMs = Date.now() - startedAt
const childStillServing = await canConnect(handle.port)

process.stdout.write(`${JSON.stringify({ stopped: true, elapsedMs, childStillServing })}\n`)
