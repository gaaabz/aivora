import { spawn } from "node:child_process"
import { accessSync, constants, readFileSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { delimiter, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { DEV_SERVER } from "./dev-server.mjs"

/**
 * The dev stack: bundle main + preload + backend with esbuild, start Vite for the
 * renderer, then launch Electron with the dev server URL. `pnpm dev` and the acceptance
 * harness share this module so both run exactly the same thing.
 */

export const ROOT = fileURLToPath(new URL("../..", import.meta.url))

/**
 * The scripted ACP peer the dev stack falls back to when no agent is available.
 *
 * `pnpm dev` has to be usable out of the box: without an agent, pressing send in the chat had
 * nothing to answer it, so the harness could not be tried at all. This fixture is the stand-in the
 * specs allow for (S4) and the same one the suite drives, so a dev turn is a real turn: a real
 * child process, a real ACP lifecycle, a real event stream.
 *
 * It is the *last* choice: `resolveAgentEnv` takes a command the owner named, then an installed
 * `opencode acp`, and only then this peer — and it says which one in one line. The fallback lives
 * **here**, in the dev orchestration, and nowhere else: the backend's production entry point
 * (`apps/backend/src/index.ts`) still refuses with no command, because a shipped build must never
 * start an agent nobody asked for. A real CLI is the owner's to name in `AIVORA_AGENT_COMMAND`
 * (and `AIVORA_AGENT_ARGS`), which this fallback never overrides.
 */
export const DEMO_AGENT_SCRIPT = "apps/backend/test/fixtures/acp-peer.mjs"

/** Which of the fixture's scripts the demo agent plays: one turn that ends on its own. */
const DEMO_AGENT_MODE = "complete"

/**
 * The ACP CLI this machine may already carry, and the subcommand that makes it an ACP server.
 *
 * `opencode acp` speaks ACP over stdio with no extra dependency, so it is the agent the dev stack
 * prefers when the owner named none: pressing send then reaches a real model instead of a script.
 */
export const ACP_CLI = "opencode"
export const ACP_CLI_ARGS = Object.freeze(["acp"])

/** Which agent a resolution chose: what the owner named, an installed ACP CLI, or the demo peer. */
export const AGENT_SOURCE = Object.freeze({
  NAMED: "named",
  CLI: "acp-cli",
  DEMO: "demo-peer",
})

/**
 * The first executable named `name` on this environment's `PATH`, or `undefined`.
 *
 * A bare name is what the owner typed; resolving it here rather than letting `spawn` search means
 * the resolution can say *which* binary it picked, and a launch does not depend on the child's own
 * `PATH` lookup. Executability is checked, so a directory that merely holds the name is not it.
 */
export function findOnPath(name, env = process.env) {
  const path = env.PATH ?? ""
  for (const directory of path.split(delimiter)) {
    if (directory.length === 0) continue
    const candidate = join(directory, name)
    try {
      accessSync(candidate, constants.X_OK)
      if (!statSync(candidate).isFile()) continue
      return candidate
    } catch {
      // Not here, or not runnable by this user: the next entry is the answer, not an error.
    }
  }
  return undefined
}

export const RUNTIME_BUNDLE_OPTIONS = Object.freeze({
  bundle: true,
  platform: "node",
  // Electron 38 ships Node 22. Main and preload are CJS: a sandboxed preload must be.
  target: "node22",
  format: "cjs",
  external: ["electron"],
  sourcemap: true,
  logLevel: "silent",
})

export const BACKEND_BUNDLE_OPTIONS = Object.freeze({
  ...RUNTIME_BUNDLE_OPTIONS,
  define: { "import.meta.url": "__importMetaUrl" },
  banner: {
    js: 'const __importMetaUrl = require("node:url").pathToFileURL(__filename).href;',
  },
})

/** Everything Electron main loads at runtime, bundled into `apps/desktop/dist`. */
const RUNTIME_ENTRIES = [
  { entry: "apps/desktop/src/main.ts", file: "main.cjs" },
  { entry: "apps/desktop/src/preload.ts", file: "preload.cjs" },
  { entry: "apps/backend/src/index.ts", file: "backend.cjs", options: BACKEND_BUNDLE_OPTIONS },
]

export async function buildRuntime({
  log = () => {},
  outdir = "apps/desktop/dist",
  sourcemap = true,
} = {}) {
  const sources = []
  for (const { entry, file, options = RUNTIME_BUNDLE_OPTIONS } of RUNTIME_ENTRIES) {
    const { metafile } = await build({
      ...options,
      sourcemap,
      metafile: true,
      absWorkingDir: ROOT,
      entryPoints: [join(ROOT, entry)],
      outfile: join(ROOT, outdir, file),
    })
    sources.push(...Object.keys(metafile.inputs).map((source) => join(ROOT, source)))
    log(`bundled ${outdir}/${file}`)
  }
  return sources
}

/** True when Electron's SUID helper can actually be used (root-owned, mode 4755). */
function suidHelperUsable() {
  try {
    const require = createRequire(import.meta.url)
    const helper = join(dirname(require("electron")), "chrome-sandbox")
    const stats = statSync(helper)
    return stats.uid === 0 && (stats.mode & 0o4000) !== 0
  } catch {
    return false
  }
}

/** True when the kernel lets this user create the user namespace Chromium sandboxes in. */
function userNamespacesAllowed() {
  const read = (path) => {
    try {
      return readFileSync(path, "utf8").trim()
    } catch {
      return undefined
    }
  }

  if (read("/proc/sys/kernel/apparmor_restrict_unprivileged_userns") === "1") return false
  if (read("/proc/sys/kernel/unprivileged_userns_clone") === "0") return false
  const maxNamespaces = read("/proc/sys/user/max_user_namespaces")
  if (maxNamespaces !== undefined && Number(maxNamespaces) <= 0) return false
  return true
}

/**
 * Linux only: choose the sandbox mechanism Chromium will actually be able to use.
 *
 * Chromium aborts when the SUID helper exists but is not root-owned 4755 (the normal state
 * of a dev install), so when user namespaces are available we point it at that sandbox
 * instead. Only when neither mechanism is usable does the launch fall back to
 * `--no-sandbox`, and it says so loudly: `webPreferences.sandbox` stays true and the
 * renderer still has no Node access, but the OS-level process sandbox is then missing.
 *
 * Exported so another run launches Electron identically instead of deciding again: the T14
 * acceptance's browser lane (`scripts/lib/agency-browser-runner.mjs`) is an Electron main too.
 */
export function electronSandboxArgs(log = () => {}) {
  if (process.platform !== "linux") return []
  if (suidHelperUsable()) return []
  if (userNamespacesAllowed()) return ["--disable-setuid-sandbox"]

  log(
    "aivora: WARN no usable Chromium sandbox on this host (Electron's SUID helper is not root-owned 4755 and unprivileged user namespaces are blocked); launching with --no-sandbox",
  )
  return ["--no-sandbox"]
}

export async function startRenderer({ log = () => {} } = {}) {
  const { createServer } = await import("vite")
  const server = await createServer({
    configFile: join(ROOT, "apps/web/vite.config.ts"),
    root: join(ROOT, "apps/web"),
    // Given here rather than read from the config file, so `AIVORA_DEV_PORT` is honoured: the
    // config file's own defaults are what a bare `vite` run uses, and this overrides them.
    server: { host: DEV_SERVER.host, port: DEV_SERVER.port, strictPort: true },
  })
  await server.listen()
  log(`renderer dev server on ${DEV_SERVER.url}`)
  return server
}

function prefixLines(stream, label, log) {
  stream.setEncoding("utf8")
  let buffer = ""
  stream.on("data", (chunk) => {
    buffer += chunk
    let index = buffer.indexOf("\n")
    while (index !== -1) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (line.trim().length > 0) log(`${label} ${line}`)
      index = buffer.indexOf("\n")
    }
  })
}

/**
 * The environment main is launched with.
 *
 * `AIVORA_RENDERER_URL` is the renderer origin, which is also the backend's whole `Origin`
 * allowlist for the session (`main.ts` derives it once from this value). It comes from
 * `DEV_SERVER`, so `AIVORA_DEV_PORT` moves the stack, the window and the allowlist together —
 * which is why nothing here takes the URL as an argument: one source, no second way in.
 */
export function rendererEnv(overrides = {}) {
  return { ...process.env, AIVORA_RENDERER_URL: DEV_SERVER.url, ...overrides }
}

/**
 * The agent environment `pnpm dev` launches main with, resolved in one fixed order.
 *
 *  1. `AIVORA_AGENT_COMMAND` — the owner named one, so nothing here overrides it (nor its
 *     `AIVORA_AGENT_ARGS`), including when a caller passes it as an override.
 *  2. `opencode acp` — an ACP CLI that is already installed and needs no new dependency, found on
 *     `PATH` and passed as the absolute path this lookup proved runnable.
 *  3. The scripted demo peer — `pnpm dev` has to be usable out of the box, and without an agent
 *     pressing send had nothing to answer it. This fixture is the stand-in the specs allow for
 *     (S4) and the same one the suite drives, so a dev turn is still a real turn: a real child
 *     process, a real ACP lifecycle, a real event stream.
 *
 * One log line always names which of the three is in use, because the owner has to know whether he
 * is talking to a model or to a demo — an agent that looked real and was not would be worse than
 * no agent at all. The default lives **here**, in the dev orchestration, and nowhere else: the
 * backend's production entry point (`apps/backend/src/index.ts`) still refuses with no command, so
 * a shipped build never starts an agent nobody asked for.
 *
 * Applied by `scripts/dev.mjs` alone: the acceptance run shares `startDevStack` but names its own
 * environment, and a run that pins "the composer has no agent to send to" must not quietly get one.
 */
export function resolveAgentEnv(env = process.env, { log = () => {}, find = findOnPath } = {}) {
  const named = env.AIVORA_AGENT_COMMAND
  if (named !== undefined && named.trim().length > 0) {
    log(`aivora dev: agent is AIVORA_AGENT_COMMAND (${named.trim()}) — named by you`)
    return { source: AGENT_SOURCE.NAMED, env: {} }
  }

  const cli = find(ACP_CLI, env)
  if (cli !== undefined) {
    log(`aivora dev: agent is ${ACP_CLI} acp (${cli}) — an installed ACP CLI, so a real model`)
    return {
      source: AGENT_SOURCE.CLI,
      env: { AIVORA_AGENT_COMMAND: cli, AIVORA_AGENT_ARGS: JSON.stringify(ACP_CLI_ARGS) },
    }
  }

  log(
    `aivora dev: agent is the scripted demo peer (${DEMO_AGENT_SCRIPT}) — no ACP CLI on PATH, so this is a demo and not a model; name a real one in AIVORA_AGENT_COMMAND`,
  )
  return {
    source: AGENT_SOURCE.DEMO,
    env: {
      AIVORA_AGENT_COMMAND: process.execPath,
      AIVORA_AGENT_ARGS: JSON.stringify([join(ROOT, DEMO_AGENT_SCRIPT), DEMO_AGENT_MODE]),
    },
  }
}

export function spawnElectron({ env = {}, log = () => {} } = {}) {
  const require = createRequire(import.meta.url)
  const electronBinary = require("electron")
  const sandboxArgs = electronSandboxArgs(log)

  const child = spawn(electronBinary, [...sandboxArgs, join(ROOT, "apps/desktop/dist/main.cjs")], {
    cwd: ROOT,
    env: rendererEnv(env),
    stdio: ["ignore", "pipe", "pipe"],
  })

  prefixLines(child.stdout, "[electron]", log)
  prefixLines(child.stderr, "[electron:err]", log)

  return child
}

/**
 * Starts the whole dev flow. The window is opened by Electron main only after the
 * backend announced its ephemeral port.
 */
export async function startDevStack({ env = {}, log = () => {} } = {}) {
  await buildRuntime({ log })
  const renderer = await startRenderer({ log })
  const electron = spawnElectron({ env, log })

  const closed = new Promise((resolve) => {
    electron.once("exit", (code, signal) => resolve({ code, signal }))
  })

  return {
    electron,
    mainPid: electron.pid,
    closed,
    rendererUrl: DEV_SERVER.url,
    async close() {
      if (electron.exitCode === null && electron.signalCode === null) electron.kill("SIGTERM")
      await renderer.close()
    },
  }
}
