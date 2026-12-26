import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import type { ModelSelection, ProviderSecrets, ProviderSettings } from "@aivora/contracts"
import { afterAll, describe, expect, it, vi } from "vitest"
import type { ClaudeQuery, ClaudeQueryFn } from "../src/providers/claude/claude-adapter.ts"
import { createClaudeAdapter } from "../src/providers/claude/claude-adapter.ts"
import { claudeExtraArgs } from "../src/providers/claude/claude-options.ts"
import { createCodexAdapter } from "../src/providers/codex/codex-adapter.ts"
import type { VersionProber } from "../src/providers/registry.ts"
import { createProviderRegistry, type ProviderProbe } from "../src/providers/registry.ts"
import {
  createProviderSettingsStore,
  PROVIDER_SETTINGS_FILE,
  splitLaunchArgs,
} from "../src/providers/settings-store.ts"
import { startServer } from "../src/server.ts"

const root = mkdtempSync(join(tmpdir(), "aivora-provider-settings-"))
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

function fakeCli(dir: string, name: string, version: string): { path: string; log: string } {
  const log = join(dir, `${name}.log`)
  const script = join(dir, `${name}.mjs`)
  writeFileSync(
    script,
    [
      `import { appendFileSync } from "node:fs"`,
      `const args = process.argv.slice(2)`,
      `const keys = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "PLAIN_VAR", "SECRET_VAR"]`,
      `const env = Object.fromEntries(keys.map((key) => [key, process.env[key]]))`,
      `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, env }) + "\\n")`,
      `if (args.includes("--version")) process.stdout.write(${JSON.stringify(`${version}\n`)})`,
    ].join("\n"),
  )
  if (process.platform === "win32") {
    const path = join(dir, `${name}.cmd`)
    writeFileSync(path, `@"${process.execPath}" "${script}" %*\r\n`)
    return { path, log }
  }
  const path = join(dir, name)
  writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 })
  return { path, log }
}

interface Launch {
  readonly args: string[]
  readonly env: Record<string, string | undefined>
}

function launches(log: string): Launch[] {
  return existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Launch)
    : []
}

function settingsOf(providers: ProviderSettings["providers"]): ProviderSettings {
  return { version: 1, providers }
}

const SELECTION_CLAUDE: ModelSelection = {
  provider: "claude",
  model: "claude-sonnet-4-6",
  options: [],
}
const SELECTION_CODEX: ModelSelection = { provider: "codex", model: "gpt-5", options: [] }

function recordingQuery() {
  const calls: { options: Record<string, unknown> }[] = []
  const queryFn: ClaudeQueryFn = (params) => {
    calls.push({ options: params.options as Record<string, unknown> })
    let release: () => void = () => undefined
    const closed = new Promise<void>((resolve) => {
      release = resolve
    })
    return {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          await closed
          return { value: undefined, done: true as const }
        },
      }),
      interrupt: async () => undefined,
      close: () => release(),
      initializationResult: async () => ({}),
      setPermissionMode: async () => undefined,
    } as unknown as ClaudeQuery
  }
  return { calls, queryFn }
}

describe("the provider settings store", () => {
  it("answers defaults when the file is missing and writes nothing", () => {
    const dir = freshDir()
    const store = createProviderSettingsStore({ dir })
    expect(store.view()).toEqual({
      version: 1,
      instances: {},
      providers: {
        claude: {
          enabled: true,
          binaryPath: "",
          homePath: "",
          launchArgs: "",
          customModels: [],
          environment: [],
        },
        codex: {
          enabled: true,
          binaryPath: "",
          homePath: "",
          launchArgs: "",
          customModels: [],
          environment: [],
        },
      },
    })
    const runtime = store.runtime("codex", { PATH: "p" })
    expect(runtime).toMatchObject({ enabled: true, command: "codex", launchArgs: [] })
    expect(runtime.binary).toBeUndefined()
    expect(runtime.env).toEqual({ PATH: "p" })
    expect(readdirSync(dir)).toEqual([])
  })

  it("preserves unknown fields of the existing file on rewrite", () => {
    const dir = freshDir()
    writeFileSync(
      join(dir, PROVIDER_SETTINGS_FILE),
      JSON.stringify({
        version: 1,
        futureTop: { a: 1 },
        providers: {
          claude: { binaryPath: "old", futureField: 7 },
          gemini: { anything: true },
        },
      }),
    )
    const store = createProviderSettingsStore({ dir })
    store.save(settingsOf({ claude: { enabled: false, binaryPath: "new" } }))
    expect(JSON.parse(readFileSync(join(dir, PROVIDER_SETTINGS_FILE), "utf8"))).toEqual({
      version: 1,
      futureTop: { a: 1 },
      instances: {
        claude: {
          driver: "claude",
          enabled: false,
          config: { binaryPath: "new" },
          futureField: 7,
        },
      },
    })
  })

  it("writes atomically and leaves no temporary file behind", () => {
    const dir = freshDir()
    const store = createProviderSettingsStore({ dir })
    store.save(settingsOf({ codex: { binaryPath: "/opt/codex" } }))
    store.save(settingsOf({ codex: { binaryPath: "/opt/codex2" } }))
    expect(readdirSync(dir)).toEqual([PROVIDER_SETTINGS_FILE])
    expect(JSON.parse(readFileSync(join(dir, PROVIDER_SETTINGS_FILE), "utf8"))).toEqual({
      version: 1,
      instances: { codex: { driver: "codex", config: { binaryPath: "/opt/codex2" } } },
    })
  })

  it("drops an empty field from the file and falls back to the default", () => {
    const dir = freshDir()
    const store = createProviderSettingsStore({ dir })
    store.save(
      settingsOf({ claude: { binaryPath: "/opt/claude", homePath: "/h", launchArgs: "-x" } }),
    )
    expect(store.runtime("claude", {}).command).toBe("/opt/claude")
    store.save(
      settingsOf({ claude: { binaryPath: "", homePath: "", launchArgs: "", environment: [] } }),
    )
    const written = JSON.parse(readFileSync(join(dir, PROVIDER_SETTINGS_FILE), "utf8"))
    expect(written.instances.claude).toEqual({ driver: "claude" })
    expect(store.runtime("claude", {}).command).toBe("claude")
    expect(store.view().providers.claude?.binaryPath).toBe("")
  })

  it("persists a sensitive entry by name only and keeps its value in memory", () => {
    const dir = freshDir()
    const store = createProviderSettingsStore({ dir })
    store.save(
      settingsOf({
        claude: {
          environment: [
            { name: "PLAIN_VAR", sensitive: false, value: "plain-value" },
            { name: "SECRET_VAR", sensitive: true },
          ],
        },
      }),
    )
    store.setSecrets({ providers: { claude: { SECRET_VAR: "hunter2-secret" } } })
    const text = readFileSync(join(dir, PROVIDER_SETTINGS_FILE), "utf8")
    expect(text).not.toContain("hunter2-secret")
    expect(JSON.parse(text).instances.claude.environment).toEqual([
      { name: "PLAIN_VAR", sensitive: false, value: "plain-value" },
      { name: "SECRET_VAR", sensitive: true },
    ])
    expect(readdirSync(dir)).toEqual([PROVIDER_SETTINGS_FILE])
    expect(store.view().providers.claude?.environment).toEqual([
      { name: "PLAIN_VAR", sensitive: false, value: "plain-value" },
      { name: "SECRET_VAR", sensitive: true, value: "", valueRedacted: true, configured: true },
    ])
    const runtime = store.runtime("claude", { KEEP: "k" })
    expect(runtime.env).toMatchObject({
      KEEP: "k",
      PLAIN_VAR: "plain-value",
      SECRET_VAR: "hunter2-secret",
    })
  })

  it("expands ~ in the binary and home paths", () => {
    const dir = freshDir()
    const home = freshDir()
    const store = createProviderSettingsStore({ dir, homeDir: home })
    store.save(settingsOf({ codex: { binaryPath: "~/bin/codex", homePath: "~/.codex-x" } }))
    const runtime = store.runtime("codex", {})
    expect(runtime.command).toBe(join(home, "bin", "codex"))
    expect(runtime.env.CODEX_HOME).toBe(join(home, ".codex-x"))
  })

  it("reports only the providers whose effective config changed", () => {
    const store = createProviderSettingsStore({})
    const base = settingsOf({ claude: { binaryPath: "a" }, codex: { binaryPath: "b" } })
    expect(store.save(base).sort()).toEqual(["claude", "codex"])
    expect(store.save(base)).toEqual([])
    expect(
      store.save(settingsOf({ claude: { binaryPath: "a" }, codex: { binaryPath: "c" } })),
    ).toEqual(["codex"])
    expect(
      store.save(
        settingsOf({
          claude: { binaryPath: "a", environment: [{ name: "X", sensitive: false, value: "1" }] },
          codex: { binaryPath: "c" },
        }),
      ),
    ).toEqual(["claude"])
    const secrets: ProviderSecrets = { providers: { codex: { X: "s" } } }
    expect(store.setSecrets(secrets)).toEqual([])
    store.save(
      settingsOf({
        claude: { binaryPath: "a", environment: [{ name: "X", sensitive: false, value: "1" }] },
        codex: { binaryPath: "c", environment: [{ name: "X", sensitive: true }] },
      }),
    )
    expect(store.setSecrets({ providers: { codex: { X: "s2" } } })).toEqual(["codex"])
    expect(store.setSecrets({ providers: { codex: { X: "s2" } } })).toEqual([])
  })
})

describe("a settings file that cannot be trusted", () => {
  const corrupt = "{not json"

  it("refuses to save over a corrupt file and leaves it unchanged", () => {
    const dir = freshDir()
    const file = join(dir, PROVIDER_SETTINGS_FILE)
    writeFileSync(file, corrupt)
    const store = createProviderSettingsStore({ dir })
    expect(() => store.save(settingsOf({ codex: { binaryPath: "/new" } }))).toThrow()
    expect(readFileSync(file, "utf8")).toBe(corrupt)
    expect(readdirSync(dir)).toEqual([PROVIDER_SETTINGS_FILE])
    expect(store.runtime("claude", {}).enabled).toBe(false)
    expect(store.runtime("codex", {}).enabled).toBe(false)
  })

  it("refuses to save when the file cannot be read for a reason other than absence", () => {
    const dir = freshDir()
    const file = join(dir, PROVIDER_SETTINGS_FILE)
    mkdirSync(file)
    const store = createProviderSettingsStore({ dir })
    expect(() => store.save(settingsOf({ codex: { binaryPath: "/new" } }))).toThrow()
    expect(statSync(file).isDirectory()).toBe(true)
    expect(store.runtime("codex", {}).enabled).toBe(false)
  })

  it("does not cache a failed read and recovers once the file is fixed", () => {
    const dir = freshDir()
    const file = join(dir, PROVIDER_SETTINGS_FILE)
    writeFileSync(file, corrupt)
    const store = createProviderSettingsStore({ dir })
    expect(store.runtime("codex", {}).enabled).toBe(false)
    writeFileSync(file, JSON.stringify({ version: 1, providers: { codex: { binaryPath: "/c" } } }))
    expect(store.runtime("codex", {})).toMatchObject({ enabled: true, command: "/c" })
    expect(() => store.save(settingsOf({ codex: { binaryPath: "/d" } }))).not.toThrow()
  })

  it("keeps the valid provider and keeps a disabled one disabled when an entry is invalid", () => {
    const dir = freshDir()
    writeFileSync(
      join(dir, PROVIDER_SETTINGS_FILE),
      JSON.stringify({
        version: 1,
        providers: {
          claude: { enabled: false, binaryPath: 5 },
          codex: { binaryPath: "/c", environment: [{ name: "K", sensitive: false, value: "v" }] },
        },
      }),
    )
    const store = createProviderSettingsStore({ dir })
    expect(store.runtime("claude", {}).enabled).toBe(false)
    expect(store.runtime("codex", {})).toMatchObject({ enabled: true, command: "/c" })
    expect(store.runtime("codex", {}).env.K).toBe("v")
    expect(store.view().providers.codex?.binaryPath).toBe("/c")
  })
})

describe("the binary resolution order", () => {
  it("prefers the settings path, then AIVORA_*_PATH, then PATH", async () => {
    const pathDir = freshDir()
    fakeCli(pathDir, "claude", "2.1.303")
    const envBinary = fakeCli(freshDir(), "claude-env", "2.1.302")
    const settingsBinary = fakeCli(freshDir(), "claude-settings", "2.1.301")
    const env = { ...process.env, PATH: pathDir, Path: pathDir }
    const versionOf = async (
      extra: Record<string, string>,
      configure?: (s: ReturnType<typeof createProviderSettingsStore>) => void,
    ) => {
      const store = createProviderSettingsStore({ dir: freshDir() })
      configure?.(store)
      const registry = createProviderRegistry({ env: { ...env, ...extra }, settings: store })
      const statuses = await registry.refresh("claude")
      return statuses.find((status) => status.id === "claude")?.version
    }
    expect(await versionOf({})).toBe("2.1.303")
    expect(await versionOf({ AIVORA_CLAUDE_PATH: envBinary.path })).toBe("2.1.302")
    expect(
      await versionOf({ AIVORA_CLAUDE_PATH: envBinary.path }, (store) => {
        store.save(settingsOf({ claude: { binaryPath: settingsBinary.path } }))
      }),
    ).toBe("2.1.301")
    expect(
      await versionOf({ AIVORA_CLAUDE_PATH: envBinary.path }, (store) => {
        store.save(settingsOf({ claude: { binaryPath: settingsBinary.path } }))
        store.save(settingsOf({ claude: { binaryPath: "" } }))
      }),
    ).toBe("2.1.302")
  })

  it("resolves a ~ binary path through the registry", async () => {
    const home = freshDir()
    mkdirSync(join(home, "bin"))
    const binary = fakeCli(join(home, "bin"), "claude-home", "2.1.310")
    const store = createProviderSettingsStore({ homeDir: home })
    const relativePath = relative(home, binary.path).split("\\").join("/")
    store.save(settingsOf({ claude: { binaryPath: `~/${relativePath}` } }))
    const registry = createProviderRegistry({
      env: { ...process.env, PATH: freshDir(), Path: freshDir() },
      settings: store,
    })
    const statuses = await registry.refresh("claude")
    expect(statuses.find((status) => status.id === "claude")?.version).toBe("2.1.310")
  })
})

describe("a provider disabled in the settings", () => {
  it("is neither probed nor spawned and says why", async () => {
    const dir = freshDir()
    const claude = fakeCli(dir, "claude", "2.1.300")
    const codex = fakeCli(dir, "codex", "0.156.0")
    const store = createProviderSettingsStore({})
    store.save(settingsOf({ claude: { enabled: false }, codex: { enabled: false } }))
    const registry = createProviderRegistry({
      env: { ...process.env, PATH: dir, Path: dir },
      settings: store,
    })
    const statuses = await registry.list()
    expect(statuses.find((status) => status.id === "claude")).toMatchObject({
      enabled: false,
      message: "Claude está desactivado en los ajustes de Aivora.",
    })
    expect(statuses.find((status) => status.id === "codex")).toMatchObject({
      enabled: false,
      message: "Codex está desactivado en los ajustes de Aivora.",
    })
    const env = { ...process.env, PATH: dir, Path: dir }
    const sdk = recordingQuery()
    const claudeAdapter = createClaudeAdapter({ query: sdk.queryFn, env, settings: store })
    await expect(
      claudeAdapter.start({
        threadId: "t1",
        cwd: process.cwd(),
        selection: SELECTION_CLAUDE,
        text: "hi",
      }),
    ).rejects.toThrow("Claude está desactivado en los ajustes de Aivora.")
    expect(sdk.calls).toEqual([])
    const codexAdapter = createCodexAdapter({ env, settings: store, requestTimeoutMs: 1_500 })
    await expect(
      codexAdapter.start({
        threadId: "t2",
        cwd: process.cwd(),
        selection: SELECTION_CODEX,
        text: "hi",
      }),
    ).rejects.toThrow("Codex está desactivado en los ajustes de Aivora.")
    await codexAdapter.dispose()
    expect(launches(claude.log)).toEqual([])
    expect(launches(codex.log)).toEqual([])
  })
})

describe("settings applied to probes and sessions", () => {
  it("passes binary, home, launch args and environment to the probes", async () => {
    const store = createProviderSettingsStore({})
    store.save(
      settingsOf({
        codex: {
          binaryPath: "my-codex",
          homePath: "/codex-home",
          launchArgs: "--flag 'two words'",
          environment: [
            { name: "PLAIN_VAR", sensitive: false, value: "p" },
            { name: "SECRET_VAR", sensitive: true },
          ],
        },
      }),
    )
    store.setSecrets({ providers: { codex: { SECRET_VAR: "s3cret" } } })
    const versionProbe = vi.fn<VersionProber>(async () => ({ kind: "ok", version: "0.156.0" }))
    const registry = createProviderRegistry({
      env: { PATH: "x" },
      settings: store,
      versionProbe,
    })
    const seen: unknown[] = []
    const probe: ProviderProbe = {
      probeAuth: async (context) => {
        seen.push({
          binaryPath: context.binaryPath,
          env: context.env,
          launchArgs: context.launchArgs,
        })
        return { status: "unknown" }
      },
    }
    registry.registerProbe("codex", probe)
    await registry.refresh("codex")
    expect(versionProbe.mock.calls.find((call) => call[0] === "my-codex")?.[1].env).toMatchObject({
      CODEX_HOME: "/codex-home",
      PLAIN_VAR: "p",
      SECRET_VAR: "s3cret",
    })
    expect(seen).toEqual([
      {
        binaryPath: "my-codex",
        env: { PATH: "x", CODEX_HOME: "/codex-home", PLAIN_VAR: "p", SECRET_VAR: "s3cret" },
        launchArgs: ["--flag", "two words"],
      },
    ])
  })

  it("starts a Codex session with the same binary, args, home and environment", async () => {
    const dir = freshDir()
    const codex = fakeCli(dir, "codex-custom", "0.156.0")
    const store = createProviderSettingsStore({})
    store.save(
      settingsOf({
        codex: {
          binaryPath: codex.path,
          homePath: "/codex-home",
          launchArgs: "--extra one",
          environment: [
            { name: "PLAIN_VAR", sensitive: false, value: "p" },
            { name: "SECRET_VAR", sensitive: true },
          ],
        },
      }),
    )
    store.setSecrets({ providers: { codex: { SECRET_VAR: "s3cret" } } })
    const adapter = createCodexAdapter({
      env: { ...process.env, PATH: dir, Path: dir },
      settings: store,
      requestTimeoutMs: 1_500,
    })
    await adapter
      .start({ threadId: "t1", cwd: process.cwd(), selection: SELECTION_CODEX, text: "hi" })
      .catch(() => undefined)
    await adapter.dispose()
    const [launch] = launches(codex.log)
    expect(launch?.args).toEqual(["app-server", "--extra", "one"])
    expect(launch?.env).toMatchObject({
      CODEX_HOME: "/codex-home",
      PLAIN_VAR: "p",
      SECRET_VAR: "s3cret",
    })
  })

  it("starts a Claude session with the same binary, args, home and environment", async () => {
    const store = createProviderSettingsStore({})
    store.save(
      settingsOf({
        claude: {
          binaryPath: "/opt/claude-custom",
          homePath: "/claude-home",
          launchArgs: "--add-dir /x --verbose",
          environment: [
            { name: "PLAIN_VAR", sensitive: false, value: "p" },
            { name: "SECRET_VAR", sensitive: true },
          ],
        },
      }),
    )
    store.setSecrets({ providers: { claude: { SECRET_VAR: "s3cret" } } })
    const sdk = recordingQuery()
    const adapter = createClaudeAdapter({ query: sdk.queryFn, env: { PATH: "x" }, settings: store })
    await adapter.start({
      threadId: "t1",
      cwd: process.cwd(),
      selection: SELECTION_CLAUDE,
      text: "hi",
    })
    await adapter.close("t1")
    const options = sdk.calls[0]?.options
    expect(options?.pathToClaudeCodeExecutable).toBe("/opt/claude-custom")
    expect(options?.extraArgs).toEqual({ "add-dir": "/x", verbose: null })
    expect(options?.env).toMatchObject({
      PATH: "x",
      CLAUDE_CONFIG_DIR: "/claude-home",
      PLAIN_VAR: "p",
      SECRET_VAR: "s3cret",
    })
  })
})

describe("the provider settings routes", () => {
  const TOKEN = "settings-token"
  const ORIGIN = "http://localhost:5173"
  const headers = { authorization: `Bearer ${TOKEN}`, origin: ORIGIN }

  async function withRoutes(
    run: (context: {
      base: string
      dir: string
      versionProbe: ReturnType<typeof vi.fn<VersionProber>>
      store: ReturnType<typeof createProviderSettingsStore>
    }) => Promise<void>,
  ): Promise<void> {
    const dir = freshDir()
    const store = createProviderSettingsStore({ dir })
    const versionProbe = vi.fn<VersionProber>(async () => ({ kind: "missing" }))
    const providers = createProviderRegistry({ env: { PATH: "x" }, settings: store, versionProbe })
    const server = await startServer({ token: TOKEN, allowedOrigins: [ORIGIN], providers })
    try {
      await run({ base: `http://127.0.0.1:${server.port}`, dir, versionProbe, store })
    } finally {
      await server.close()
    }
  }

  const put = (
    base: string,
    path: string,
    body: unknown,
    extra: Record<string, string> = headers,
  ) =>
    fetch(`${base}${path}`, {
      method: "PUT",
      headers: { ...extra, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })

  it("serves defaults, persists a PUT and answers the read view", async () => {
    await withRoutes(async ({ base, dir }) => {
      const first = await fetch(`${base}/providers/settings`, { headers })
      expect(first.status).toBe(200)
      expect(((await first.json()) as ProviderSettings).providers.claude?.enabled).toBe(true)
      const saved = await put(base, "/providers/settings", {
        version: 1,
        providers: { claude: { binaryPath: "/opt/claude", launchArgs: "" } },
      })
      expect(saved.status).toBe(200)
      expect(((await saved.json()) as ProviderSettings).providers.claude?.binaryPath).toBe(
        "/opt/claude",
      )
      expect(JSON.parse(readFileSync(join(dir, PROVIDER_SETTINGS_FILE), "utf8"))).toEqual({
        version: 1,
        instances: { claude: { driver: "claude", config: { binaryPath: "/opt/claude" } } },
      })
    })
  })

  it("answers a controlled 500 without values when the write fails", async () => {
    await withRoutes(async ({ base, dir }) => {
      await put(base, "/providers/settings", {
        version: 1,
        providers: { codex: { binaryPath: "/keep" } },
      })
      const file = join(dir, PROVIDER_SETTINGS_FILE)
      rmSync(file)
      mkdirSync(file)
      writeFileSync(join(file, "blocker"), "x")
      const response = await put(base, "/providers/settings", {
        version: 1,
        providers: {
          codex: {
            binaryPath: "/leak-path-123",
            environment: [{ name: "PLAIN_VAR", sensitive: false, value: "leak-value-123" }],
          },
        },
      })
      expect(response.status).toBe(500)
      const text = await response.text()
      expect(text).not.toContain("leak-path-123")
      expect(text).not.toContain("leak-value-123")
      expect(readdirSync(dir)).toEqual([PROVIDER_SETTINGS_FILE])
      const view = await fetch(`${base}/providers/settings`, { headers })
      expect(((await view.json()) as ProviderSettings).providers.codex?.binaryPath).toBe("/keep")
    })
  })

  it("answers 400 and leaves the file untouched on a malformed body", async () => {
    await withRoutes(async ({ base, dir }) => {
      await put(base, "/providers/settings", {
        version: 1,
        providers: { codex: { binaryPath: "/keep" } },
      })
      const file = join(dir, PROVIDER_SETTINGS_FILE)
      const before = readFileSync(file, "utf8")
      const bodies: unknown[] = [
        "{not json",
        [],
        { version: 2, providers: {} },
        { version: 1, providers: { gemini: {} } },
        { version: 1, providers: { claude: { enabled: "yes" } } },
        {
          version: 1,
          providers: {
            claude: {
              environment: [{ name: "SECRET_VAR", sensitive: true, value: "leak-me-123" }],
            },
          },
        },
      ]
      for (const body of bodies) {
        const response = await put(base, "/providers/settings", body)
        expect(response.status).toBe(400)
        expect(await response.text()).not.toContain("leak-me-123")
      }
      expect(readFileSync(file, "utf8")).toBe(before)
    })
  })

  it("answers 400 to Claude launch arguments its extraArgs cannot represent", async () => {
    await withRoutes(async ({ base, dir }) => {
      await put(base, "/providers/settings", {
        version: 1,
        providers: { claude: { launchArgs: "--add-dir /x --verbose" } },
      })
      const file = join(dir, PROVIDER_SETTINGS_FILE)
      const before = readFileSync(file, "utf8")
      for (const launchArgs of ["--add-dir A B", "--add-dir A --add-dir B"]) {
        const response = await put(base, "/providers/settings", {
          version: 1,
          providers: { claude: { launchArgs } },
        })
        expect(response.status).toBe(400)
      }
      expect(readFileSync(file, "utf8")).toBe(before)
      expect(claudeExtraArgs(splitLaunchArgs("--add-dir /x --verbose"))).toEqual({
        "add-dir": "/x",
        verbose: null,
      })
    })
  })

  it("answers 400 to a malformed secrets body without echoing a value", async () => {
    await withRoutes(async ({ base, store }) => {
      const response = await put(base, "/providers/secrets", {
        providers: { claude: { "bad name": "leak-me-456" } },
      })
      expect(response.status).toBe(400)
      expect(await response.text()).not.toContain("leak-me-456")
      expect(store.view().providers.claude?.environment).toEqual([])
    })
  })

  it("never returns or writes a sensitive value", async () => {
    await withRoutes(async ({ base, dir }) => {
      await put(base, "/providers/settings", {
        version: 1,
        providers: { claude: { environment: [{ name: "SECRET_VAR", sensitive: true }] } },
      })
      const secrets = await put(base, "/providers/secrets", {
        providers: { claude: { SECRET_VAR: "top-secret-789" } },
      })
      expect(secrets.status).toBe(204)
      const view = await fetch(`${base}/providers/settings`, { headers })
      const text = await view.text()
      expect(text).not.toContain("top-secret-789")
      expect(JSON.parse(text).providers.claude.environment).toEqual([
        { name: "SECRET_VAR", sensitive: true, value: "", valueRedacted: true, configured: true },
      ])
      expect(readFileSync(join(dir, PROVIDER_SETTINGS_FILE), "utf8")).not.toContain(
        "top-secret-789",
      )
    })
  })

  it("rechecks only the provider whose config changed", async () => {
    await withRoutes(async ({ base, versionProbe }) => {
      await fetch(`${base}/providers`, { headers })
      expect(versionProbe).toHaveBeenCalledTimes(2)
      versionProbe.mockClear()
      await put(base, "/providers/settings", {
        version: 1,
        providers: { claude: { binaryPath: "/opt/claude" } },
      })
      expect(versionProbe.mock.calls.map((call) => call[0])).toEqual(["/opt/claude"])
      versionProbe.mockClear()
      await put(base, "/providers/settings", {
        version: 1,
        providers: { claude: { binaryPath: "/opt/claude" } },
      })
      expect(versionProbe).not.toHaveBeenCalled()
      await put(base, "/providers/settings", {
        version: 1,
        providers: {
          claude: { binaryPath: "/opt/claude" },
          codex: { homePath: "/codex-home" },
        },
      })
      expect(versionProbe.mock.calls.map((call) => call[0])).toEqual(["codex"])
      expect(versionProbe.mock.calls[0]?.[1].env?.CODEX_HOME).toBe("/codex-home")
      versionProbe.mockClear()
      await put(base, "/providers/settings", {
        version: 1,
        providers: {
          claude: { binaryPath: "/opt/claude" },
          codex: {
            homePath: "/codex-home",
            environment: [{ name: "PLAIN_VAR", sensitive: false, value: "v" }],
          },
        },
      })
      expect(versionProbe.mock.calls.map((call) => call[0])).toEqual(["codex"])
      expect(versionProbe.mock.calls[0]?.[1].env?.PLAIN_VAR).toBe("v")
    })
  })

  it("refuses a request without the bearer or from a foreign origin", async () => {
    await withRoutes(async ({ base, dir }) => {
      const cases: [string, string, unknown][] = [
        ["GET", "/providers/settings", undefined],
        ["PUT", "/providers/settings", { version: 1, providers: { claude: { enabled: false } } }],
        ["PUT", "/providers/secrets", { providers: {} }],
      ]
      for (const [method, path, body] of cases) {
        const init = (extra: Record<string, string>): RequestInit => ({
          method,
          headers: { ...extra, "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        expect((await fetch(`${base}${path}`, init({ origin: ORIGIN }))).status).toBe(401)
        expect(
          (
            await fetch(
              `${base}${path}`,
              init({ authorization: `Bearer ${TOKEN}`, origin: "http://evil.test" }),
            )
          ).status,
        ).toBe(403)
      }
      expect(existsSync(join(dir, PROVIDER_SETTINGS_FILE))).toBe(false)
    })
  })

  it("refuses an oversized body and a wrong method", async () => {
    await withRoutes(async ({ base, dir }) => {
      const huge = await put(base, "/providers/settings", "x".repeat(3 * 1024 * 1024))
      expect(huge.status).toBe(413)
      const wrong = await fetch(`${base}/providers/secrets`, { method: "GET", headers })
      expect(wrong.status).toBe(405)
      expect(existsSync(join(dir, PROVIDER_SETTINGS_FILE))).toBe(false)
    })
  })
})
