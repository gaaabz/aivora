import { connect } from "node:net"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { type BackendHandle, createQuitGuard, startBackend } from "../src/backend.ts"

/**
 * R4-005 at the quit boundary: Electron's `before-quit` must hold the quit open for the
 * teardown it scheduled, and release it when the child is gone.
 *
 * `createQuitGuard` is what `main.ts` uses, so this drives the same decision with a real
 * supervised child: a stand-in that ignores SIGTERM, which only the SIGKILL escalation
 * can end. No assertion reaches into the guard's state; everything is observed through
 * what the guard tells its caller and through whether the child is still serving.
 */

const IGNORING_ENTRY = fileURLToPath(new URL("./fixtures/ignores-sigterm.mjs", import.meta.url))

const handles: BackendHandle[] = []

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.stop()
})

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

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return predicate()
}

describe("quit guard", () => {
  it("holds the quit until the teardown has finished, then lets it through", async () => {
    const handle = await startBackend({
      entry: IGNORING_ENTRY,
      token: "quit-guard-token-1e6b",
      allowedOrigins: ["http://127.0.0.1:5173"],
      startupTimeoutMs: 15_000,
    })
    handles.push(handle)

    const guard = createQuitGuard()
    const quits: number[] = []
    const quit = (): void => {
      quits.push(Date.now())
    }

    // The first quit is cancelled: the caller must preventDefault and wait.
    expect(guard.intercept(handle, quit)).toBe(true)
    expect(quits).toHaveLength(0)

    // A second quit while the teardown runs joins it instead of leaving early.
    expect(guard.intercept(handle, quit)).toBe(true)
    expect(quits).toHaveLength(0)

    // The child ignores SIGTERM, so this only turns true once SIGKILL has landed.
    expect(await waitUntil(() => canConnect(handle.port).then((open) => !open), 15_000)).toBe(true)
    expect(await waitUntil(() => quits.length > 0, 5_000)).toBe(true)
    expect(quits).toHaveLength(1)

    // Teardown done: the reissued quit is no longer held back.
    expect(guard.intercept(handle, quit)).toBe(false)
    expect(quits).toHaveLength(1)
  })

  it("never holds a quit when there is no child to stop", () => {
    const guard = createQuitGuard()
    const quits: number[] = []

    expect(guard.intercept(undefined, () => quits.push(Date.now()))).toBe(false)
    expect(quits).toHaveLength(0)
  })
})
