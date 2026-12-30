import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { startBackend } from "../src/backend.ts"

/**
 * Supervision of the backend child process, through its real boundary: `startBackend`
 * forks a real process and resolves only on the ready handshake. Main must log-and-stop
 * when that child dies during startup instead of hanging with no window.
 */

const BACKEND_ENTRY = fileURLToPath(new URL("../../backend/src/index.ts", import.meta.url))
const CRASHING_ENTRY = fileURLToPath(new URL("./fixtures/exit-on-start.mjs", import.meta.url))

const DATA_DIR_ENTRY = fileURLToPath(new URL("./fixtures/report-data-dir.mjs", import.meta.url))

const origins = ["http://127.0.0.1:5173"]

describe("startBackend", () => {
  it("resolves with the announced port and stops the child on demand", async () => {
    const handle = await startBackend({
      entry: BACKEND_ENTRY,
      token: "supervision-test-token-7c1d",
      allowedOrigins: origins,
      startupTimeoutMs: 15_000,
    })

    expect(handle.port).toBeGreaterThan(0)
    expect(handle.pid).toBeGreaterThan(0)

    handle.stop()

    const deadline = Date.now() + 5_000
    let alive = true
    while (Date.now() < deadline && alive) {
      try {
        process.kill(handle.pid, 0)
        await new Promise((resolve) => setTimeout(resolve, 50))
      } catch {
        alive = false
      }
    }
    expect(alive).toBe(false)
  })

  it("rejects with the child's stderr when the backend dies during startup", async () => {
    await expect(
      startBackend({
        entry: CRASHING_ENTRY,
        token: "supervision-test-token-7c1d",
        allowedOrigins: origins,
        startupTimeoutMs: 15_000,
      }),
    ).rejects.toThrow(/exited during startup[\s\S]*fixture refusing to start/)
  })

  it("hands the backend its data directory through the spawn environment", async () => {
    await expect(
      startBackend({
        entry: DATA_DIR_ENTRY,
        token: "supervision-test-token-7c1d",
        allowedOrigins: origins,
        dataDir: "C:/userData/aivora",
        documentsDir: "C:/OneDrive/Documentos",
        startupTimeoutMs: 15_000,
      }),
    ).rejects.toThrow("data-dir=C:/userData/aivora documents-dir=C:/OneDrive/Documentos")
  })
})
