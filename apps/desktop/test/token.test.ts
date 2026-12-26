import { spawn } from "node:child_process"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { createLaunchToken } from "../src/token.ts"

/**
 * The bearer belongs to one launch: fresh on every start, long enough to be
 * unguessable, and never persisted or logged. The persistence half is observed by
 * launching the real backend with a generated token in a scratch cwd and looking at
 * everything it leaves behind: its output and its files.
 */

const BACKEND_ENTRY = fileURLToPath(new URL("../../backend/src/index.ts", import.meta.url))
const BASE64URL_32_BYTES = /^[A-Za-z0-9_-]{43}$/

const scratchDirs: string[] = []

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "aivora-token-"))
  scratchDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(scratchDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("per-launch bearer token", () => {
  it("is a base64url encoding of 32 random bytes", () => {
    const token = createLaunchToken()

    expect(token).toMatch(BASE64URL_32_BYTES)
    expect(Buffer.from(token, "base64url")).toHaveLength(32)
  })

  it("is different on every launch", () => {
    const tokens = new Set(Array.from({ length: 1_024 }, () => createLaunchToken()))

    expect(tokens.size).toBe(1_024)
  })

  it("never reaches disk or the backend's output", async () => {
    const workdir = await scratch()
    const token = createLaunchToken()

    const backend = spawn(process.execPath, [BACKEND_ENTRY], {
      cwd: workdir,
      env: {
        ...process.env,
        AIVORA_BACKEND_TOKEN: token,
        AIVORA_ALLOWED_ORIGINS: '["http://127.0.0.1:5173"]',
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    })

    let output = ""
    backend.stdout?.setEncoding("utf8")
    backend.stdout?.on("data", (chunk: string) => {
      output += chunk
    })
    backend.stderr?.setEncoding("utf8")
    backend.stderr?.on("data", (chunk: string) => {
      output += chunk
    })

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("backend never announced ready")), 15_000)
      backend.once("message", () => {
        clearTimeout(timer)
        resolve()
      })
      backend.once("exit", (code) => {
        clearTimeout(timer)
        reject(new Error(`backend exited with code ${String(code)}: ${output}`))
      })
    })

    backend.kill("SIGTERM")
    await new Promise<void>((resolve) => {
      backend.once("exit", () => resolve())
    })

    expect(output.length).toBeGreaterThan(0)
    expect(output).not.toContain(token)
    expect(await readdir(workdir)).toEqual([])
  })
})
