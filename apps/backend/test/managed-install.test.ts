import { createHash } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { installArtifacts } from "../src/managed-install.ts"

vi.mock("node:timers/promises", async (original) => ({
  ...(await original<typeof import("node:timers/promises")>()),
  setTimeout: vi.fn(),
}))

const BODY = "archive"
const URL = "https://files.example.test/a"
const UNREACHABLE = `No se pudo descargar ${URL}. Revisa la conexión e inténtalo de nuevo.`

let dir: string
let percents: number[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-managed-"))
  percents = []
  vi.mocked(sleep).mockReset().mockResolvedValue(undefined)
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

const complete = async () => new Response(BODY)
const status = (code: number, headers?: Record<string, string>) => async () =>
  new Response("", { status: code, headers })
const offline = async () => {
  throw new TypeError("fetch failed")
}
const cutShort = async () => {
  const before = percents.length
  return new Response(
    new ReadableStream({
      start: (controller) => controller.enqueue(Buffer.from("XXXX")),
      async pull() {
        await vi.waitFor(() => expect(percents.length).toBeGreaterThan(before))
        throw new TypeError("terminated")
      },
    }),
  )
}

function install(first: () => Promise<Response>, then = first, signal?: AbortSignal) {
  const fetched = vi.fn(then).mockImplementationOnce(first)
  const done = installArtifacts({
    target: join(dir, "tool"),
    version: "1",
    artifacts: [
      {
        path: "",
        file: "tool.bin",
        url: URL,
        sha256: createHash("sha256").update(BODY).digest("hex"),
        bytes: BODY.length,
      },
    ],
    fetch: fetched,
    extract: async () => undefined,
    signal: signal ?? new AbortController().signal,
    onPercent: (percent) => percents.push(percent),
  })
  return { done, fetched }
}

describe("a download of a managed program", () => {
  it.each([
    ["a lost connection", offline],
    ["a 408", status(408)],
    ["a 429", status(429)],
    ["a 503", status(503)],
    ["a body cut short", cutShort],
  ])("is repeated after %s", async (_name, failure) => {
    const { done, fetched } = install(failure, complete)
    await done
    expect(fetched).toHaveBeenCalledTimes(2)
    expect(readFileSync(join(dir, "tool", "tool.bin"), "utf8")).toBe(BODY)
    expect(readdirSync(dir)).toEqual(["tool"])
  })

  it("counts only the bytes of the current attempt", async () => {
    await install(cutShort, complete).done
    expect(percents).toEqual([57, 99])
  })

  it.each([
    ["the connection", offline],
    ["the body", cutShort],
  ])(
    "fails after three attempts and growing pauses when %s keeps failing",
    async (_name, failure) => {
      const { done, fetched } = install(failure)
      await expect(done).rejects.toThrow(UNREACHABLE)
      expect(fetched).toHaveBeenCalledTimes(3)
      expect(vi.mocked(sleep).mock.calls.map(([ms]) => ms)).toEqual([2000, 4000])
      expect(readdirSync(dir)).toEqual([])
    },
  )

  it.each([
    ["another content", async () => new Response("ARCHIVE"), "no coincide"],
    ["another size", async () => new Response("arch"), "no coincide"],
    ["a 404", status(404), UNREACHABLE],
    ["a refused redirect", status(302, { location: "https://evil.example.test/a" }), UNREACHABLE],
  ])("is not repeated after %s", async (_name, answer, message) => {
    const { done, fetched } = install(answer, complete)
    await expect(done).rejects.toThrow(message)
    expect(fetched).toHaveBeenCalledOnce()
    expect(sleep).not.toHaveBeenCalled()
    expect(readdirSync(dir)).toEqual([])
  })

  it("stops during the pause and leaves nothing behind", async () => {
    const timers =
      await vi.importActual<typeof import("node:timers/promises")>("node:timers/promises")
    vi.mocked(sleep).mockImplementation((_ms, value, options) =>
      timers.setTimeout(60_000, value, options),
    )
    const stop = new AbortController()
    const { done, fetched } = install(cutShort, complete, stop.signal)
    const failed = expect(done).rejects.toThrow()
    await vi.waitFor(() => expect(sleep).toHaveBeenCalledOnce())
    stop.abort()
    await failed
    expect(fetched).toHaveBeenCalledOnce()
    expect(readdirSync(dir)).toEqual([])
  })
})
