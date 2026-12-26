import { execFile } from "node:child_process"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { describe, expect, it } from "vitest"
import { DEFAULT_DEV_PORT, DEV_PORT_ENV, devServer } from "../lib/dev-server.mjs"

/**
 * The dev renderer port is overridable, and 5173 stays the default.
 *
 * Why it matters, stated as the thing that failed: the port was a frozen constant, so a `pnpm dev`
 * window and `pnpm check:acceptance` could not coexist — the acceptance run starts its own renderer
 * on the same fixed port with `strictPort`, which is a hard failure ("Port 5173 is already in use")
 * rather than a second server. `AIVORA_DEV_PORT` moves it in every place the port is derived: the
 * dev stack, the URL main is handed as its renderer origin, and therefore the backend's `Origin`
 * allowlist, which is that URL's origin and nothing else.
 *
 * The coordinates are read once, at module load, by the modules the dev stack and the acceptance run
 * import, so the cases below that matter most run a real Node process instead of asserting a
 * function: an assertion in this process would prove neither of those modules.
 */

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const DEV_SERVER_MODULE = new URL("../lib/dev-server.mjs", import.meta.url).href
const STACK_MODULE = new URL("../lib/stack.mjs", import.meta.url).href
const run = promisify(execFile)

/** The module's own `DEV_SERVER`, from a real process with the given environment. */
async function devServerOfProcess(env) {
  const { stdout } = await run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const m = await import(${JSON.stringify(DEV_SERVER_MODULE)}); process.stdout.write(JSON.stringify(m.DEV_SERVER))`,
    ],
    { cwd: ROOT, env: { ...process.env, ...env } },
  )
  return JSON.parse(stdout)
}

/**
 * The `AIVORA_RENDERER_URL` a spawned main is handed, from a real process: `stack.mjs` reads
 * `DEV_SERVER` once, at module load, and that frozen value is what `rendererEnv` puts in main's
 * environment — and therefore the origin `main.ts` hands the backend as its whole allowlist.
 */
async function rendererUrlOfProcess(env) {
  const { stdout } = await run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const m = await import(${JSON.stringify(STACK_MODULE)}); process.stdout.write(m.rendererEnv().AIVORA_RENDERER_URL)`,
    ],
    { cwd: ROOT, env: { ...process.env, ...env } },
  )
  return stdout
}

/** The environment of this process without the override, so the default is really the default. */
function withoutOverride() {
  const env = { ...process.env }
  delete env[DEV_PORT_ENV]
  return env
}

describe("the dev renderer port", () => {
  it("stays on 5173 when nothing asks for another one", () => {
    expect(DEFAULT_DEV_PORT).toBe(5173)
    expect(devServer({})).toEqual({
      host: "127.0.0.1",
      port: 5173,
      url: "http://127.0.0.1:5173",
    })
    // An empty value is an unset one, the way an inherited shell variable behaves.
    expect(devServer({ [DEV_PORT_ENV]: "" })).toEqual(devServer({}))
  })

  it("honours AIVORA_DEV_PORT in every coordinate it derives", () => {
    expect(devServer({ [DEV_PORT_ENV]: "5199" })).toEqual({
      host: "127.0.0.1",
      port: 5199,
      url: "http://127.0.0.1:5199",
    })
  })

  it.each(["abc", "0", "70000", "-1", "51.73", " 5199", "5199 "])(
    "refuses %j instead of quietly falling back to 5173",
    (raw) => {
      expect(() => devServer({ [DEV_PORT_ENV]: raw })).toThrow(DEV_PORT_ENV)
    },
  )

  it("is the default in a real process with the variable unset", async () => {
    expect(await devServerOfProcess(withoutOverride())).toEqual({
      host: "127.0.0.1",
      port: 5173,
      url: "http://127.0.0.1:5173",
    })
  })

  it("is overridden in a real process that sets the variable", async () => {
    expect(await devServerOfProcess({ [DEV_PORT_ENV]: "5288" })).toEqual({
      host: "127.0.0.1",
      port: 5288,
      url: "http://127.0.0.1:5288",
    })
  })

  it("hands main 5173 as its renderer origin when nothing overrides it", async () => {
    const url = await rendererUrlOfProcess(withoutOverride())

    expect(url).toBe("http://127.0.0.1:5173")
    // The backend's allowlist compares a bare origin, and `env.ts` refuses a trailing slash; main
    // derives the allowlist entry with `new URL(url).origin`, so the URL it is handed is that.
    expect(new URL(url).origin).toBe(url)
  })

  it("hands main the overridden origin, which is therefore the backend's allowlist", async () => {
    const url = await rendererUrlOfProcess({ [DEV_PORT_ENV]: "5199" })

    expect(url).toBe("http://127.0.0.1:5199")
    expect(new URL(url).origin).toBe(url)
  })
})
