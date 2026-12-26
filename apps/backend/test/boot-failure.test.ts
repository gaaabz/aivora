import { type ChildProcess, spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"

/**
 * Boot failure is observed through the real boundary: main forks the entry point and
 * only learns why the backend refused to start when the `failed` IPC message actually
 * arrives before the child exits. The second case uses a payload larger than the IPC
 * pipe buffer, which is dropped when the send is not flushed.
 */

const BACKEND_ENTRY = fileURLToPath(new URL("../src/index.ts", import.meta.url))
const FAILURE_FIXTURE = fileURLToPath(new URL("./fixtures/boot-failure-entry.ts", import.meta.url))

const children: ChildProcess[] = []
const TOKEN = "boot-failure-token-9b4d2e71"

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  }
})

function exitCodeOf(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => {
    child.once("exit", (code) => resolve(code))
  })
}

function collect(stream: NodeJS.ReadableStream | null): () => string {
  let output = ""
  stream?.setEncoding("utf8")
  stream?.on("data", (chunk: string) => {
    output += chunk
  })
  return () => output
}

describe("backend boot failure", () => {
  it("delivers the failed IPC message to main before the process exits", async () => {
    const backend = spawn(process.execPath, [BACKEND_ENTRY], {
      env: {
        ...process.env,
        AIVORA_BACKEND_TOKEN: TOKEN,
        // Not a bare origin, so `readBackendEnv` refuses to boot.
        AIVORA_ALLOWED_ORIGINS: '["http://127.0.0.1:5173/"]',
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    })
    children.push(backend)

    const stderrOf = collect(backend.stderr)
    const exited = exitCodeOf(backend)

    const message = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("main never received the failed IPC message")),
        15_000,
      )
      backend.once("message", (received: unknown) => {
        clearTimeout(timer)
        resolve(received as Record<string, unknown>)
      })
      backend.once("exit", (code, signal) => {
        clearTimeout(timer)
        reject(
          new Error(
            `backend exited (code=${String(code)} signal=${String(signal)}) before sending the failed message`,
          ),
        )
      })
    })

    expect(message.type).toBe("failed")
    expect(String(message.message)).toContain("is not a bare origin")
    expect(message.message).not.toContain(TOKEN)

    expect(await exited).toBe(1)
    expect(stderrOf()).not.toContain(TOKEN)
  })

  it("flushes a failure larger than the IPC pipe buffer before exiting", async () => {
    const fixture = spawn(process.execPath, [FAILURE_FIXTURE], {
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    })
    children.push(fixture)

    const stderrOf = collect(fixture.stderr)
    const received: unknown[] = []
    fixture.on("message", (message: unknown) => {
      received.push(message)
    })
    const exited = exitCodeOf(fixture)

    // Do not read the IPC channel while the fixture writes: an unflushed send fills the
    // pipe buffer, so the process exit truncates the message before main ever sees it.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 750)

    const expected = `fixture boot failure: ${"x".repeat(1_000_000)}`
    expect(await exited).toBe(1)
    expect(stderrOf()).toBe("")
    expect(received).toHaveLength(1)
    expect(received[0]).toEqual({ type: "failed", message: expected })
  })
})
