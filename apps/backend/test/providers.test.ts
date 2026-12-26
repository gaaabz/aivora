import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ProviderStatus, SelectModelOptionDescriptor } from "@aivora/contracts"
import type { Options as ClaudeOptions } from "@anthropic-ai/claude-agent-sdk"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { readBackendEnv } from "../src/env.ts"
import { buildModelCatalog } from "../src/providers/catalog.ts"
import type { ClaudeQueryFn } from "../src/providers/claude/claude-adapter.ts"
import { claudeExecutable } from "../src/providers/claude/claude-options.ts"
import { accountResult } from "../src/providers/codex/codex-probe.ts"
import { probeVersion, resolveBinary, type VersionProbeResult } from "../src/providers/probe-cli.ts"
import {
  type AuthProbeResult,
  createProviderRegistry,
  type DetectedProviderId,
  type ProviderProbe,
  type ProviderRegistryOptions,
} from "../src/providers/registry.ts"
import { registryOptionsFromEnv } from "../src/providers/routes.ts"
import { startServer } from "../src/server.ts"

const root = mkdtempSync(join(tmpdir(), "aivora-providers-"))
afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

let counter = 0
function freshDir(): string {
  counter += 1
  const dir = join(root, String(counter))
  mkdirSync(dir)
  return dir
}

type FakeMode = { version: string } | { fail: true } | { hang: string }

function fakeBinary(dir: string, name: string, mode: FakeMode): void {
  const script = join(dir, `${name}.mjs`)
  const body =
    "version" in mode
      ? `process.stdout.write(${JSON.stringify(`${mode.version} (fake)\n`)})`
      : "fail" in mode
        ? "process.exit(3)"
        : `import { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(mode.hang)}, String(process.pid))\nsetInterval(() => {}, 1000)`
  writeFileSync(script, body)
  if (process.platform === "win32") {
    writeFileSync(join(dir, `${name}.cmd`), `@"${process.execPath}" "${script}" %*\r\n`)
  } else {
    writeFileSync(join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, {
      mode: 0o755,
    })
  }
}

function envWithPath(dir: string): Record<string, string | undefined> {
  return { ...process.env, PATH: dir, Path: dir }
}

function claudeSdk(initialization: () => Promise<unknown>): ClaudeQueryFn {
  return (() => ({
    initializationResult: initialization,
    close: () => undefined,
  })) as unknown as ClaudeQueryFn
}

const claudeSdkUnavailable = claudeSdk(() => Promise.reject(new Error("no sdk in tests")))

function registryFor(dir: string, extra: Partial<ProviderRegistryOptions> = {}) {
  return createProviderRegistry({
    env: envWithPath(dir),
    claude: { query: claudeSdkUnavailable },
    ...extra,
  })
}

async function statusOf(
  id: DetectedProviderId,
  dir: string,
  extra: Partial<ProviderRegistryOptions> = {},
  probe?: ProviderProbe,
): Promise<ProviderStatus> {
  const registry = registryFor(dir, extra)
  if (probe !== undefined) registry.registerProbe(id, probe)
  const all = await registry.refresh(id)
  const found = all.find((status) => status.id === id)
  if (found === undefined) throw new Error(`no status for ${id}`)
  return found
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitUntil(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return true
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return check()
}

const authenticated: ProviderProbe = {
  probeAuth: async () => ({ status: "authenticated", accountLabel: "owner@example.test" }),
}

describe("the version probe", () => {
  it("reports a claude missing from PATH as not installed", async () => {
    const status = await statusOf("claude", freshDir())
    expect(status).toMatchObject({
      installed: false,
      status: "error",
      auth: "unknown",
      message:
        "No se encontró Claude Agent CLI (`claude`). Instálalo o indica su ruta en Ajustes › Proveedores.",
    })
  })

  it("reports a binary that exits non-zero as installed but failing", async () => {
    const dir = freshDir()
    fakeBinary(dir, "claude", { fail: true })
    const status = await statusOf("claude", dir)
    expect(status).toMatchObject({
      installed: true,
      status: "warning",
      message:
        "Claude Agent CLI está instalado, pero no se pudo ejecutar. Reinstálalo o revisa su ruta en Ajustes si el aviso continúa.",
    })
  })

  it("times out a hung binary and terminates its process", async () => {
    const dir = freshDir()
    const pidFile = join(dir, "pid")
    fakeBinary(dir, "claude", { hang: pidFile })
    const status = await statusOf("claude", dir, { versionTimeoutMs: 1_500 })
    expect(status).toMatchObject({
      installed: true,
      status: "warning",
      message:
        "Claude Agent CLI está instalado, pero tardó demasiado en responder. Puedes enviar mensajes; Aivora volverá a comprobarlo en unos segundos.",
    })
    const pid = Number(readFileSync(pidFile, "utf8"))
    expect(await waitUntil(() => !isAlive(pid), 10_000)).toBe(true)
  })

  it("honours an explicit binary path", async () => {
    const dir = freshDir()
    fakeBinary(dir, "my-claude", { version: "2.1.300" })
    const binary = join(dir, process.platform === "win32" ? "my-claude.cmd" : "my-claude")
    const status = await statusOf("claude", freshDir(), { binaries: { claude: binary } })
    expect(status.version).toBe("2.1.300")
  })

  it.each([
    ["claude", "2.1.300", "supported"],
    ["claude", "2.1.200", "graceful"],
    ["claude", "2.1.100", "unsupported"],
    ["codex", "0.156.0", "supported"],
    ["codex", "0.150.0", "unsupported"],
    ["codex", "0.140.0", "broken"],
  ] as const)("classifies %s %s as %s", async (id, version, expected) => {
    const dir = freshDir()
    fakeBinary(dir, id, { version })
    const status = await statusOf(id, dir)
    expect(status.version).toBe(version)
    expect(status.compatibility?.status).toBe(expected)
  })

  it("warns on a ready provider with an unsupported version and errors on a broken one", async () => {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.100" })
    fakeBinary(dir, "codex", { version: "0.140.0" })
    const claude = await statusOf("claude", dir, {}, authenticated)
    const codex = await statusOf("codex", dir, {}, authenticated)
    expect(claude.status).toBe("warning")
    expect(claude.message).toContain("no está soportado")
    expect(codex.status).toBe("error")
    expect(codex.compatibility).toMatchObject({ status: "broken" })
  })
})

describe("the probe deadlines and rechecks", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function slowVersion(delays: number[]) {
    const calls: number[] = []
    const prober = vi.fn(
      (_command: string, probeOptions: { readonly timeoutMs?: number }) =>
        new Promise<VersionProbeResult>((resolve) => {
          const delay = delays[Math.min(calls.length, delays.length - 1)] as number
          calls.push(probeOptions.timeoutMs ?? -1)
          const done = setTimeout(() => resolve({ kind: "ok", version: "2.1.300" }), delay)
          setTimeout(() => {
            clearTimeout(done)
            resolve({ kind: "failed", timedOut: true })
          }, probeOptions.timeoutMs ?? 0)
        }),
    )
    return { prober, calls }
  }

  async function claudeAfter(
    delays: number[],
    env: Record<string, string | undefined> = {},
  ): Promise<{
    status: Promise<ProviderStatus | undefined>
    registry: ReturnType<typeof createProviderRegistry>
    prober: ReturnType<typeof slowVersion>["prober"]
    calls: number[]
  }> {
    const { prober, calls } = slowVersion(delays)
    const registry = createProviderRegistry({ env, versionProbe: prober })
    registry.registerProbe("claude", authenticated)
    const status = registry
      .refresh("claude")
      .then((all) => all.find((entry) => entry.id === "claude"))
    return { status, registry, prober, calls }
  }

  it("lets a claude version probe that takes 10 s finish ready", async () => {
    const { status, calls } = await claudeAfter([10_000])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await status).toMatchObject({ installed: true, status: "ready" })
    expect(calls).toEqual([20_000])
  })

  it("leaves a claude version probe over 20 s in warning and retries it after 30 s", async () => {
    const { status, registry, prober } = await claudeAfter([25_000, 10])
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await status).toMatchObject({
      installed: true,
      status: "warning",
      message:
        "Claude Agent CLI está instalado, pero tardó demasiado en responder. Puedes enviar mensajes; Aivora volverá a comprobarlo en unos segundos.",
    })
    expect(prober).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(prober).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(prober).toHaveBeenCalledTimes(2)
    const retried = registry.refresh("claude")
    await vi.advanceTimersByTimeAsync(10)
    expect((await retried).find((entry) => entry.id === "claude")?.status).toBe("ready")
    expect(prober).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1)
    expect(prober).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(prober).toHaveBeenCalledTimes(3)
  })

  it("lengthens the claude deadline with a larger AIVORA_CLAUDE_PROBE_TIMEOUT_MS", async () => {
    const { status, calls } = await claudeAfter([25_000], {
      AIVORA_CLAUDE_PROBE_TIMEOUT_MS: "30000",
    })
    await vi.advanceTimersByTimeAsync(25_000)
    expect(await status).toMatchObject({ status: "ready" })
    expect(calls).toEqual([30_000])
  })

  it("ignores a smaller AIVORA_CLAUDE_PROBE_TIMEOUT_MS", async () => {
    const { status, calls } = await claudeAfter([10_000], {
      AIVORA_CLAUDE_PROBE_TIMEOUT_MS: "5000",
    })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await status).toMatchObject({ status: "ready" })
    expect(calls).toEqual([20_000])
  })
})

describe("the CLI environment", () => {
  it("launches the CLI without ELECTRON_RUN_AS_NODE", async () => {
    const dir = freshDir()
    const envFile = join(dir, "env.json")
    const script = join(dir, "claude.mjs")
    writeFileSync(
      script,
      `import { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(envFile)}, JSON.stringify({ electron: process.env.ELECTRON_RUN_AS_NODE ?? null }))\nprocess.stdout.write("2.1.300\\n")`,
    )
    if (process.platform === "win32") {
      writeFileSync(join(dir, "claude.cmd"), `@"${process.execPath}" "${script}" %*\r\n`)
    } else {
      writeFileSync(
        join(dir, "claude"),
        `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
        {
          mode: 0o755,
        },
      )
    }
    const result = await probeVersion("claude", {
      env: { ...envWithPath(dir), ELECTRON_RUN_AS_NODE: "1" },
    })
    expect(result).toEqual({ kind: "ok", version: "2.1.300" })
    expect(JSON.parse(readFileSync(envFile, "utf8"))).toEqual({ electron: null })
  })
})

describe("the default claude probe", () => {
  async function claudeWith(initialization: () => Promise<unknown>): Promise<ProviderStatus> {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.300" })
    return statusOf("claude", dir, { claude: { query: claudeSdk(initialization) } })
  }

  it("is ready when the account has a token source other than none", async () => {
    const status = await claudeWith(async () => ({
      account: { tokenSource: "claude.ai", subscriptionType: "Claude Max" },
      models: [],
    }))
    expect(status).toMatchObject({
      installed: true,
      status: "ready",
      auth: "authenticated",
      message: "Claude Max",
    })
  })

  it("is ready when the token source is absent but an email is reported", async () => {
    const status = await claudeWith(async () => ({
      account: { email: "owner@example.test" },
      models: [],
    }))
    expect(status).toMatchObject({ installed: true, status: "ready", auth: "authenticated" })
  })

  it("is ready when the token source is none but a subscription is reported", async () => {
    const status = await claudeWith(async () => ({
      account: { tokenSource: "none", subscriptionType: "pro" },
      models: [],
    }))
    expect(status).toMatchObject({ status: "ready", auth: "authenticated" })
  })

  it("errors as unauthenticated only with token source none and nothing else", async () => {
    const status = await claudeWith(async () => ({
      account: { tokenSource: "none" },
      models: [],
    }))
    expect(status).toMatchObject({
      installed: true,
      status: "error",
      auth: "unauthenticated",
      message: "Claude Code no tiene sesión iniciada. Iníciala en Ajustes › Proveedores.",
    })
  })

  it("warns with unknown auth when the probe fails", async () => {
    const status = await claudeWith(() => Promise.reject(new Error("boom")))
    expect(status).toMatchObject({
      installed: true,
      status: "warning",
      auth: "unknown",
    })
    expect(status.message).toContain(
      "No se pudo comprobar la sesión de Claude: la CLI no llegó a arrancar.",
    )
  })

  it("warns with unknown auth when the probe times out", async () => {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.300" })
    const status = await statusOf("claude", dir, {
      sessionProbeTimeoutMs: 200,
      claude: { query: claudeSdk(() => new Promise(() => {})) },
    })
    expect(status).toMatchObject({ installed: true, status: "warning", auth: "unknown" })
    expect(status.message).toContain("la comprobación tardó demasiado")
  })

  it("recovers authenticated on retry after a timed-out first attempt", async () => {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.300" })
    let calls = 0
    const status = await statusOf("claude", dir, {
      authProbeTimeoutMs: 100,
      claude: {
        query: claudeSdk(() => {
          calls += 1
          return calls === 1
            ? new Promise(() => {})
            : Promise.resolve({
                account: { tokenSource: "claude.ai", subscriptionType: "Claude Max" },
                models: [],
              })
        }),
      },
    })
    expect(status).toMatchObject({
      installed: true,
      status: "ready",
      auth: "authenticated",
      message: "Claude Max",
    })
    expect(calls).toBeGreaterThanOrEqual(2)
  })

  it("warns with a no-account cause when initialization has no readable account", async () => {
    const status = await claudeWith(async () => ({ models: [] }))
    expect(status).toMatchObject({
      installed: true,
      status: "warning",
      auth: "unknown",
    })
    expect(status.message).toContain("la CLI no informó de ninguna cuenta")
  })

  it("names a non-standard CLAUDE_CONFIG_DIR when auth cannot be verified", async () => {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.300" })
    const configDir = join(dir, "elsewhere-claude-config")
    const status = await statusOf("claude", dir, {
      env: { ...envWithPath(dir), CLAUDE_CONFIG_DIR: configDir },
      claude: { query: claudeSdk(() => Promise.reject(new Error("boom"))) },
    })
    expect(status).toMatchObject({ status: "warning", auth: "unknown" })
    expect(status.message).toContain("no llegó a arrancar")
    expect(status.message).toContain(configDir)
  })

  it("names a non-standard CLAUDE_CONFIG_DIR when unauthenticated", async () => {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.300" })
    const configDir = join(dir, "elsewhere-claude-config")
    const status = await statusOf("claude", dir, {
      env: { ...envWithPath(dir), CLAUDE_CONFIG_DIR: configDir },
      claude: {
        query: claudeSdk(async () => ({ account: { tokenSource: "none" }, models: [] })),
      },
    })
    expect(status).toMatchObject({ status: "error", auth: "unauthenticated" })
    expect(status.message).toContain("Ajustes › Proveedores")
    expect(status.message).toContain(configDir)
  })
})

describe("the codex account rule", () => {
  it("treats any reported account as authenticated", () => {
    expect(accountResult({ account: { type: "chatgpt", planType: "plus" } })).toEqual({
      status: "authenticated",
      accountLabel: "ChatGPT Plus",
    })
    expect(accountResult({ account: { type: "apiKey" } })).toMatchObject({
      status: "authenticated",
    })
    expect(accountResult({ account: { type: "amazonBedrock" } })).toEqual({
      status: "authenticated",
    })
  })

  it("is unauthenticated without an account when OpenAI auth is required", () => {
    expect(accountResult({ account: null, requiresOpenaiAuth: true })).toMatchObject({
      status: "unauthenticated",
    })
  })
})

describe("the authentication port", () => {
  it("warns when the probe throws", async () => {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.300" })
    const status = await statusOf(
      "claude",
      dir,
      {},
      {
        probeAuth: () => Promise.reject(new Error("boom")),
      },
    )
    expect(status).toMatchObject({ status: "warning", auth: "unknown" })
  })

  it("errors when the probe reports no session", async () => {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.300" })
    const status = await statusOf(
      "claude",
      dir,
      {},
      {
        probeAuth: async () => ({ status: "unauthenticated" }),
      },
    )
    expect(status).toMatchObject({
      status: "error",
      auth: "unauthenticated",
      message: "Claude Code no tiene sesión iniciada. Iníciala en Ajustes › Proveedores.",
    })
  })

  it("is ready with the account label when authenticated", async () => {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.300" })
    const status = await statusOf("claude", dir, {}, authenticated)
    expect(status).toMatchObject({
      status: "ready",
      auth: "authenticated",
      message: "owner@example.test",
    })
  })

  it("marks a disabled provider without probing it", async () => {
    const status = await statusOf("claude", freshDir(), { disabled: ["claude"] })
    expect(status).toMatchObject({
      enabled: false,
      status: "warning",
      message: "Claude está desactivado en los ajustes de Aivora.",
    })
  })

  it("does not let a hung probe block the other provider", async () => {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.300" })
    fakeBinary(dir, "codex", { version: "0.156.0" })
    const registry = registryFor(dir, { sessionProbeTimeoutMs: 60_000 })
    registry.registerProbe("claude", { probeAuth: () => new Promise(() => {}) })
    registry.registerProbe("codex", authenticated)
    const codex = await registry.refresh("codex")
    expect(codex.find((status) => status.id === "codex")?.status).toBe("ready")
  })

  it("bounds a hung probe with its timeout", async () => {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.300" })
    const status = await statusOf(
      "claude",
      dir,
      { sessionProbeTimeoutMs: 200 },
      {
        probeAuth: () => new Promise(() => {}),
      },
    )
    expect(status).toMatchObject({ status: "warning", auth: "unknown" })
    expect(status.message).toContain("la comprobación tardó demasiado")
  })

  it("retries a timed-out claude auth probe once and recovers when it then succeeds", async () => {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.300" })
    let calls = 0
    const status = await statusOf(
      "claude",
      dir,
      { authProbeTimeoutMs: 100 },
      {
        probeAuth: () => {
          calls += 1
          return calls === 1
            ? new Promise(() => {})
            : Promise.resolve({ status: "authenticated", accountLabel: "owner@example.test" })
        },
      },
    )
    expect(calls).toBe(2)
    expect(status).toMatchObject({
      status: "ready",
      auth: "authenticated",
      message: "owner@example.test",
    })
  })

  it("stays unknown with a timeout cause after exhausting the claude auth retry", async () => {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.300" })
    let calls = 0
    const status = await statusOf(
      "claude",
      dir,
      { authProbeTimeoutMs: 100 },
      {
        probeAuth: () => {
          calls += 1
          return new Promise(() => {})
        },
      },
    )
    expect(calls).toBe(2)
    expect(status).toMatchObject({ status: "warning", auth: "unknown" })
    expect(status.message).toContain("la comprobación tardó demasiado")
  })

  it("does not retry a timed-out codex auth probe", async () => {
    const dir = freshDir()
    fakeBinary(dir, "codex", { version: "0.156.0" })
    let calls = 0
    const status = await statusOf(
      "codex",
      dir,
      { sessionProbeTimeoutMs: 100 },
      {
        probeAuth: () => {
          calls += 1
          return new Promise(() => {})
        },
      },
    )
    expect(calls).toBe(1)
    expect(status).toMatchObject({ status: "warning", auth: "unknown" })
    expect(status.message).toContain("No se pudo comprobar la sesión de Codex.")
  })
})

describe("a claude that is installed and signed in", () => {
  const SIGNED_IN = {
    account: { email: "owner@example.test", subscriptionType: "Claude Max" },
    models: [{ value: "claude-opus-5-5", displayName: "Opus", supportedEffortLevels: ["low"] }],
  }

  function recordingSdk(answer: (options: ClaudeOptions) => Promise<unknown>) {
    const calls: ClaudeOptions[] = []
    const query = ((params: { options: ClaudeOptions }) => {
      calls.push(params.options)
      return { initializationResult: () => answer(params.options), close: () => undefined }
    }) as unknown as ClaudeQueryFn
    return { calls, query }
  }

  function installed(): string {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.300" })
    return dir
  }

  it("reads account and models in one start without the user's settings or MCP servers", async () => {
    const { calls, query } = recordingSdk(async () => SIGNED_IN)
    const status = await statusOf("claude", installed(), { claude: { query } })
    expect(status).toMatchObject({ status: "ready", message: "Claude Max" })
    expect(status.models.map((model) => model.slug)).toContain("claude-opus-5-5")
    expect(status.modelsRetained).toBeUndefined()
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ settingSources: [], strictMcpConfig: true })
  })

  it("repeats with the user's settings, still without hooks or MCP, when no account is found", async () => {
    const { calls, query } = recordingSdk(async (options) =>
      options.settingSources === undefined
        ? { account: { tokenSource: "none", apiKeySource: "apiKeyHelper" }, models: [] }
        : { account: { tokenSource: "none" }, models: [] },
    )
    const status = await statusOf("claude", installed(), { claude: { query } })
    expect(status).toMatchObject({ status: "ready", auth: "authenticated" })
    expect(calls).toHaveLength(2)
    expect(calls[1]).toMatchObject({ strictMcpConfig: true, settings: { disableAllHooks: true } })
  })

  it("closes a claude that does not answer before the deadline", async () => {
    const closed = vi.fn()
    const query = (() => ({
      initializationResult: () => new Promise(() => {}),
      close: closed,
    })) as unknown as ClaudeQueryFn
    await statusOf("claude", installed(), { claude: { query }, authProbeTimeoutMs: 100 })
    expect(closed).toHaveBeenCalledTimes(2)
  })

  it("keeps the verified status through passing failures and drops it on a real sign-out", async () => {
    let version: VersionProbeResult = { kind: "ok", version: "2.1.300" }
    let auth: () => Promise<AuthProbeResult> = authenticated.probeAuth as never
    let clock = 0
    const registry = createProviderRegistry({
      env: {},
      versionProbe: async () => version,
      now: () => {
        clock += 1_000
        return new Date(clock)
      },
    })
    registry.registerProbe("claude", { probeAuth: () => auth() })
    const claude = async () =>
      (await registry.refresh("claude")).find((status) => status.id === "claude")
    const first = await claude()
    expect(first).toMatchObject({ status: "ready", auth: "authenticated" })
    const same = {
      status: "ready",
      auth: "authenticated",
      message: "owner@example.test",
      version: "2.1.300",
      checkedAt: first?.checkedAt,
    }
    auth = () => Promise.reject(new Error("busy"))
    expect(await claude()).toMatchObject(same)
    version = { kind: "failed", timedOut: true }
    expect(await claude()).toMatchObject(same)
    version = { kind: "failed", timedOut: false }
    expect(await claude()).toMatchObject(same)
    version = { kind: "ok", version: "2.1.300" }
    auth = async () => ({ status: "unauthenticated" })
    expect(await claude()).toMatchObject({ status: "error", auth: "unauthenticated" })
    auth = () => Promise.reject(new Error("busy"))
    expect(await claude()).toMatchObject({ status: "warning", auth: "unknown" })
    version = { kind: "missing" }
    expect(await claude()).toMatchObject({ status: "error", installed: false })
  })
})

describe("the claude executable", () => {
  it("prefers a runnable file over a shell shim and leaves a shim to the bundled one", () => {
    const shim = freshDir()
    writeFileSync(join(shim, "claude"), "#!/bin/sh\n")
    writeFileSync(join(shim, "claude.cmd"), "")
    const env = { PATH: shim, PATHEXT: ".EXE;.CMD" }
    expect(resolveBinary("claude", env, "win32")).toBe(join(shim, "claude.cmd"))
    expect(claudeExecutable("claude", env, "win32")).toBeUndefined()
    const native = freshDir()
    writeFileSync(join(native, "claude.exe"), "")
    expect(claudeExecutable("claude", { ...env, PATH: native }, "win32")).toBe(
      join(native, "claude.exe"),
    )
    expect(claudeExecutable("claude", { ...env, PATH: freshDir() }, "win32")).toBeUndefined()
    expect(claudeExecutable("/opt/missing", env)).toBe("/opt/missing")
  })
})

describe("the bundled catalog", () => {
  it("exposes the claude effort descriptor and fast mode where declared", () => {
    const models = buildModelCatalog("claude", "2.1.300", undefined)
    expect(models.map((model) => model.slug)).toEqual([
      "claude-fable-5-2",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
    ])
    for (const model of models) {
      const effort = model.optionDescriptors.find(
        (descriptor) => descriptor.id === "effort",
      ) as SelectModelOptionDescriptor
      expect(effort.label).toBe("Reasoning")
      expect(effort.options.map((option) => option.id)).toEqual([
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultrathink",
      ])
      expect(
        effort.options.filter((option) => option.isDefault).map((option) => option.id),
      ).toEqual(["medium"])
      expect(effort.options.find((option) => option.id === "xhigh")?.label).toBe("Extra High")
      expect(model.optionDescriptors).toContainEqual({
        type: "boolean",
        id: "ultracode",
        label: "Ultracode",
      })
      expect(effort.promptInjectedValues).toEqual(["ultrathink"])
    }
    const withFast = models
      .filter((model) => model.optionDescriptors.some((descriptor) => descriptor.id === "fastMode"))
      .map((model) => model.slug)
    expect(withFast).toEqual(["claude-fable-5-2", "claude-opus-5-5"])
  })

  it("lists codex models by minimum version without descriptors", () => {
    expect(buildModelCatalog("codex", "0.153.0", undefined)).toEqual([
      { slug: "gpt-6.1-sol", name: "GPT-6.1 Sol", optionDescriptors: [] },
      { slug: "gpt-6-astra", name: "GPT-6 Astra", optionDescriptors: [] },
    ])
  })

  it("adds CLI-reported models with Default plus the reported levels", () => {
    const models = buildModelCatalog("claude", "2.1.300", [
      { slug: "default" },
      { slug: "claude-opus-5-5[1m]", efforts: ["low"] },
      { slug: "claude-mystery-9", supportsEffort: true, efforts: ["low", "high"] },
    ])
    expect(models.map((model) => model.slug)).toEqual([
      "claude-fable-5-2",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
      "claude-mystery-9",
    ])
    const mystery = models.at(-1)?.optionDescriptors[0] as SelectModelOptionDescriptor
    expect(mystery.options.map((option) => [option.id, option.label])).toEqual([
      ["default", "Default"],
      ["low", "Low"],
      ["high", "High"],
    ])
  })

  it("merges probe models through the registry", async () => {
    const dir = freshDir()
    fakeBinary(dir, "claude", { version: "2.1.300" })
    const status = await statusOf(
      "claude",
      dir,
      {},
      {
        ...authenticated,
        probeModels: async () => [{ slug: "claude-new-1", efforts: ["max"] }],
      },
    )
    expect(status.models.map((model) => model.slug)).toContain("claude-new-1")
  })
})

describe("the provider environment", () => {
  const VALID = {
    AIVORA_BACKEND_TOKEN: "t",
    AIVORA_ALLOWED_ORIGINS: '["http://localhost:5173"]',
  }

  it("reads binary paths and disabled ids", () => {
    const env = readBackendEnv({
      ...VALID,
      AIVORA_CLAUDE_PATH: " /opt/claude ",
      AIVORA_CODEX_PATH: "/opt/codex",
      AIVORA_PROVIDERS_DISABLED: '["codex"]',
    })
    expect(env.providers).toEqual({
      claudePath: "/opt/claude",
      codexPath: "/opt/codex",
      disabled: ["codex"],
    })
    expect(registryOptionsFromEnv(env.providers ?? {})).toEqual({
      binaries: { claude: "/opt/claude", codex: "/opt/codex" },
      disabled: ["codex"],
    })
  })

  it("leaves providers absent when nothing is set", () => {
    expect(readBackendEnv(VALID).providers).toBeUndefined()
  })

  it.each([
    [{ AIVORA_CLAUDE_PATH: "  " }, "AIVORA_CLAUDE_PATH must name a binary"],
    [{ AIVORA_CODEX_PATH: "" }, "AIVORA_CODEX_PATH must name a binary"],
    [{ AIVORA_PROVIDERS_DISABLED: "nope" }, "AIVORA_PROVIDERS_DISABLED is not valid JSON"],
    [{ AIVORA_PROVIDERS_DISABLED: '"claude"' }, "must be a JSON array"],
    [{ AIVORA_PROVIDERS_DISABLED: '["gemini"]' }, "not a provider id: gemini"],
  ])("refuses %o", (extra, message) => {
    expect(() => readBackendEnv({ ...VALID, ...extra })).toThrow(message)
  })
})

describe("the provider routes", () => {
  const TOKEN = "provider-token"
  const ORIGIN = "http://localhost:5173"

  async function withServer(
    run: (base: string) => Promise<void>,
    extra: Partial<ProviderRegistryOptions> = {},
  ): Promise<void> {
    const dir = freshDir()
    fakeBinary(dir, "codex", { version: "0.156.0" })
    let tick = 0
    const providers = registryFor(dir, {
      now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
      ...extra,
    })
    const server = await startServer({ token: TOKEN, allowedOrigins: [ORIGIN], providers })
    try {
      await run(`http://127.0.0.1:${server.port}`)
    } finally {
      await server.close()
    }
  }

  it("lists providers with a missing claude", async () => {
    await withServer(async (base) => {
      const response = await fetch(`${base}/providers`, {
        headers: { authorization: `Bearer ${TOKEN}`, origin: ORIGIN },
      })
      expect(response.status).toBe(200)
      const body = (await response.json()) as { providers: ProviderStatus[] }
      expect(body.providers.map((status) => status.id)).toEqual(["claude", "codex"])
      expect(body.providers[0]).toMatchObject({
        installed: false,
        status: "error",
        message:
          "No se encontró Claude Agent CLI (`claude`). Instálalo o indica su ruta en Ajustes › Proveedores.",
      })
    })
  })

  it("refuses refresh without a bearer and from a foreign origin", async () => {
    await withServer(async (base) => {
      const noBearer = await fetch(`${base}/providers/refresh`, {
        method: "POST",
        headers: { origin: ORIGIN },
      })
      expect(noBearer.status).toBe(401)
      const foreign = await fetch(`${base}/providers/refresh`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, origin: "http://evil.test" },
      })
      expect(foreign.status).toBe(403)
      const listForeign = await fetch(`${base}/providers`, {
        headers: { authorization: `Bearer ${TOKEN}`, origin: "http://evil.test" },
      })
      expect(listForeign.status).toBe(403)
    })
  })

  it("updates checkedAt on refresh", async () => {
    await withServer(async (base) => {
      const headers = { authorization: `Bearer ${TOKEN}`, origin: ORIGIN }
      const first = (await (await fetch(`${base}/providers`, { headers })).json()) as {
        providers: ProviderStatus[]
      }
      const refreshed = await fetch(`${base}/providers/refresh`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ providerId: "codex", refreshModels: true }),
      })
      expect(refreshed.status).toBe(200)
      const second = (await refreshed.json()) as { providers: ProviderStatus[] }
      const before = first.providers.find((status) => status.id === "codex")?.checkedAt
      const after = second.providers.find((status) => status.id === "codex")?.checkedAt
      expect(before).toBeDefined()
      expect(after).not.toBe(before)
      expect(second.providers.find((status) => status.id === "claude")?.checkedAt).toBe(
        first.providers.find((status) => status.id === "claude")?.checkedAt,
      )
    })
  })

  it("refuses a malformed refresh body", async () => {
    await withServer(async (base) => {
      const response = await fetch(`${base}/providers/refresh`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, origin: ORIGIN },
        body: JSON.stringify({ providerId: "gemini" }),
      })
      expect(response.status).toBe(404)
      expect(((await response.json()) as { error: string }).error).toBe("invalid_argument")
      const malformed = await fetch(`${base}/providers/refresh`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, origin: ORIGIN },
        body: JSON.stringify({ instanceId: "bad id!" }),
      })
      expect(malformed.status).toBe(400)
    })
  })
})
