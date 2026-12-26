/**
 * Test fixture: a backend stand-in that refuses to stop on SIGTERM.
 *
 * It behaves like the real entry point towards the supervisor (listens on loopback, then
 * announces `{ type: "ready", port }` over the fork channel) but ignores SIGTERM, so the
 * only thing that can end it is the SIGKILL escalation that `stop()` schedules.
 */
import { createServer } from "node:http"

process.on("SIGTERM", () => {})
process.on("SIGINT", () => {})

const server = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/plain; charset=utf-8" })
  response.end("pong")
})

server.listen(0, "127.0.0.1", () => {
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : 0
  process.send?.({ type: "ready", port })
})
