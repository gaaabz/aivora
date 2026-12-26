import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { describe, expect, it } from "vitest"
import {
  instanceContinuationKey,
  mergeInstanceEnvironment,
  resolveInstanceHomeDir,
} from "../instance-environment.ts"
import { createProviderRegistry, type ProviderProbe } from "../registry.ts"
import { createProviderSettingsStore, PROVIDER_SETTINGS_FILE } from "../settings-store.ts"

function freshDir(): string {
  return mkdtempSync(join(tmpdir(), "aivora-instances-"))
}

function settingsFile(dir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, PROVIDER_SETTINGS_FILE), "utf8")) as Record<
    string,
    unknown
  >
}

const authedProbe = (label?: string): ProviderProbe => ({
  probeAuth: async () => ({
    status: "authenticated",
    ...(label === undefined ? {} : { accountLabel: label }),
  }),
  probeModels: async () => [],
})

describe("instance settings store", () => {
  it("migrates a legacy providers file to instances on read and write", () => {
    const dir = freshDir()
    writeFileSync(
      join(dir, PROVIDER_SETTINGS_FILE),
      JSON.stringify({
        version: 1,
        providers: {
          claude: {
            enabled: false,
            binaryPath: "/bin/claude",
            homePath: "/home/claude-x",
            environment: [{ name: "PLAIN", sensitive: false, value: "v" }],
          },
          codex: { launchArgs: "--flag" },
        },
      }),
    )
    const store = createProviderSettingsStore({ dir, homeDir: dir })
    const view = store.view()
    expect(view.instances?.["claude"]).toEqual({
      driver: "claude",
      enabled: false,
      config: { binaryPath: "/bin/claude", homePath: "/home/claude-x" },
      environment: [{ name: "PLAIN", sensitive: false, value: "v" }],
    })
    expect(view.instances?.["codex"]).toEqual({
      driver: "codex",
      config: { launchArgs: "--flag" },
    })
    store.applyMutation({
      operation: "upsert",
      instanceId: "codex",
      instance: { driver: "codex", config: { launchArgs: "--other" } },
    })
    const written = settingsFile(dir)
    expect(written.providers).toBeUndefined()
    const instances = written.instances as Record<string, Record<string, unknown>>
    expect(instances["claude"]?.config).toEqual({
      binaryPath: "/bin/claude",
      homePath: "/home/claude-x",
    })
    expect(instances["codex"]?.config).toEqual({ launchArgs: "--other" })
    rmSync(dir, { recursive: true, force: true })
  })

  it("creates, upserts and removes instances with secret cleanup", () => {
    const dir = freshDir()
    const store = createProviderSettingsStore({ dir, homeDir: dir })
    store.applyMutation({
      operation: "create",
      instanceId: "claude_personal",
      instance: {
        driver: "claude",
        displayName: "Claude personal",
        environment: [{ name: "API_TOKEN", sensitive: true }],
      },
    })
    store.setSecrets({
      instances: { claude_personal: { API_TOKEN: "secret-1" } },
      providers: {},
    })
    expect(store.runtime("claude_personal", {}).env.API_TOKEN).toBe("secret-1")
    expect(() =>
      store.applyMutation({
        operation: "create",
        instanceId: "claude_personal",
        instance: { driver: "claude" },
      }),
    ).toThrow()
    expect(() =>
      store.applyMutation({
        operation: "create",
        instanceId: "claude",
        instance: { driver: "claude" },
      }),
    ).toThrow()
    store.applyMutation({ operation: "remove", instanceId: "claude_personal" })
    expect(store.instance("claude_personal")).toBeUndefined()
    expect(store.view().instances?.["claude_personal"]).toBeUndefined()
    expect(settingsFile(dir).instances).not.toHaveProperty("claude_personal")
    rmSync(dir, { recursive: true, force: true })
  })

  it("resolves binary, home and environment per instance", () => {
    const dir = freshDir()
    const home = freshDir()
    const store = createProviderSettingsStore({
      dir,
      homeDir: home,
      defaults: { binaries: { claude: "/env/claude", codex: "/env/codex" } },
    })
    store.applyMutation({
      operation: "create",
      instanceId: "claude_personal",
      instance: {
        driver: "claude",
        config: { binaryPath: "~/bin/claude-x", homePath: "~/cfg-x" },
        environment: [
          { name: "EXTRA", sensitive: false, value: "1" },
          { name: "path", sensitive: false, value: "inst-path" },
        ],
      },
    })
    const personal = store.runtime("claude_personal", {
      PATH: "base",
      ELECTRON_RUN_AS_NODE: "1",
      AIVORA_CLAUDE_PATH: "/nope/claude",
    })
    expect(personal.command).toBe(join(home, "bin", "claude-x"))
    expect(personal.env.CLAUDE_CONFIG_DIR).toBe(join(home, "cfg-x"))
    expect(personal.env.EXTRA).toBe("1")
    expect(personal.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    if (process.platform === "win32") {
      expect(personal.env.PATH).toBeUndefined()
      expect(personal.env.path).toBe("inst-path")
    }
    const custom = store.runtime("codex", {
      AIVORA_CODEX_PATH: "/env/codex2",
      CODEX_HOME: "/inherited/codex-home",
    })
    expect(custom.command).toBe("/env/codex")
    const noHome = store.runtime("codex", { CODEX_HOME: "/inherited/codex-home" })
    expect(noHome.env.CODEX_HOME).toBe("/inherited/codex-home")
    expect(custom.continuationKey).toBe(`codex:home:${resolve("/inherited/codex-home")}`)
    rmSync(dir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  it("does not apply AIVORA_*_PATH to non-default instances", () => {
    const dir = freshDir()
    const store = createProviderSettingsStore({ dir, homeDir: dir })
    store.applyMutation({
      operation: "create",
      instanceId: "claude_extra",
      instance: { driver: "claude" },
    })
    const runtime = store.runtime("claude_extra", { AIVORA_CLAUDE_PATH: "/spy/claude" })
    expect(runtime.command).toBe("claude")
    expect(runtime.binary).toBeUndefined()
    rmSync(dir, { recursive: true, force: true })
  })

  it("resolves the home directory by homePath, instance variable, inherited, then default", () => {
    const base = { baseEnv: { CLAUDE_CONFIG_DIR: "/inherited" }, homeDir: "/home/u" }
    expect(resolveInstanceHomeDir("claude", { ...base, homePath: "~/x" })).toBe(
      join("/home/u", "x"),
    )
    expect(
      resolveInstanceHomeDir("claude", {
        ...base,
        variables: [{ name: "CLAUDE_CONFIG_DIR", sensitive: false, value: "/from-vars" }],
      }),
    ).toBe("/from-vars")
    expect(resolveInstanceHomeDir("claude", base)).toBe("/inherited")
    expect(resolveInstanceHomeDir("codex", { baseEnv: {}, homeDir: "/home/u" })).toBe(
      join("/home/u", ".codex"),
    )
  })

  it("merges instance environment case-insensitively on Windows", () => {
    const env = mergeInstanceEnvironment(
      { PATH: "a", Path: "b", KEEP: "k" },
      [{ name: "path", sensitive: false, value: "inst" }],
      undefined,
      "win32",
    )
    expect(env.path).toBe("inst")
    expect(env.PATH).toBeUndefined()
    expect(env.Path).toBeUndefined()
    expect(env.KEEP).toBe("k")
  })

  it("shares a continuation key across a symlinked directory and separates distinct ones", () => {
    const real = freshDir()
    const link = join(freshDir(), "link")
    symlinkSync(real, link, "junction")
    const direct = instanceContinuationKey("claude", real)
    const viaLink = instanceContinuationKey("claude", link)
    expect(viaLink).toBe(direct)
    expect(instanceContinuationKey("claude", join(freshDir(), "other"))).not.toBe(direct)
    rmSync(real, { recursive: true, force: true })
  })

  it("orders descriptors by driver with the default instance first", () => {
    const dir = freshDir()
    const store = createProviderSettingsStore({ dir, homeDir: dir })
    store.applyMutation({
      operation: "create",
      instanceId: "codex_extra",
      instance: { driver: "codex" },
    })
    store.applyMutation({
      operation: "create",
      instanceId: "claude_extra",
      instance: { driver: "claude" },
    })
    expect(store.instances().map((d) => d.instanceId)).toEqual([
      "claude",
      "claude_extra",
      "codex",
      "codex_extra",
    ])
    rmSync(dir, { recursive: true, force: true })
  })

  it("rejects an upsert whose driver does not match a reserved instance id and leaves the file intact", () => {
    const dir = freshDir()
    const store = createProviderSettingsStore({ dir, homeDir: dir })
    store.applyMutation({
      operation: "upsert",
      instanceId: "claude",
      instance: { driver: "claude", config: { binaryPath: "/bin/claude" } },
    })
    const before = readFileSync(join(dir, PROVIDER_SETTINGS_FILE), "utf8")
    expect(() =>
      store.applyMutation({
        operation: "upsert",
        instanceId: "claude",
        instance: { driver: "codex", config: { binaryPath: "/bin/codex" } },
      }),
    ).toThrow("must match the reserved instance id 'claude'")
    expect(readFileSync(join(dir, PROVIDER_SETTINGS_FILE), "utf8")).toBe(before)
    expect(store.instance("claude")?.driver).toBe("claude")
    rmSync(dir, { recursive: true, force: true })
  })

  it("preserves unknown fields of untouched sibling instances on mutation and on save", () => {
    const dir = freshDir()
    writeFileSync(
      join(dir, PROVIDER_SETTINGS_FILE),
      JSON.stringify({
        version: 1,
        instances: {
          claude: {
            driver: "claude",
            futureField: 7,
            config: { binaryPath: "/bin/claude", futureConfigField: "keep" },
          },
          codex: { driver: "codex", otherFuture: { nested: true } },
        },
      }),
    )
    const store = createProviderSettingsStore({ dir, homeDir: dir })
    store.applyMutation({
      operation: "upsert",
      instanceId: "codex",
      instance: { driver: "codex", config: { binaryPath: "/bin/codex2" } },
    })
    let instances = settingsFile(dir).instances as Record<string, Record<string, unknown>>
    expect(instances["claude"]).toEqual({
      driver: "claude",
      futureField: 7,
      config: { binaryPath: "/bin/claude", futureConfigField: "keep" },
    })
    expect(instances["codex"]).toEqual({
      driver: "codex",
      otherFuture: { nested: true },
      config: { binaryPath: "/bin/codex2" },
    })
    store.save({
      version: 1,
      instances: { codex: { driver: "codex", config: { binaryPath: "/bin/codex3" } } },
      providers: {},
    })
    instances = settingsFile(dir).instances as Record<string, Record<string, unknown>>
    expect(instances["claude"]?.futureField).toBe(7)
    expect(
      (instances["claude"]?.config as Record<string, unknown> | undefined)?.futureConfigField,
    ).toBe("keep")
    expect(instances["codex"]?.otherFuture).toEqual({ nested: true })
    rmSync(dir, { recursive: true, force: true })
  })

  it("removing a default instance deletes its entry and secrets and keeps the implicit default", () => {
    const dir = freshDir()
    const store = createProviderSettingsStore({ dir, homeDir: dir })
    store.applyMutation({
      operation: "upsert",
      instanceId: "claude",
      instance: {
        driver: "claude",
        config: { binaryPath: "/bin/claude" },
        environment: [{ name: "TOKEN", sensitive: true }],
      },
    })
    store.setSecrets({ instances: { claude: { TOKEN: "secret-1" } }, providers: {} })
    expect(store.runtime("claude", {}).env.TOKEN).toBe("secret-1")
    store.applyMutation({ operation: "remove", instanceId: "claude" })
    expect(settingsFile(dir).instances).not.toHaveProperty("claude")
    expect(store.view().instances?.["claude"]).toBeUndefined()
    expect(store.runtime("claude", {}).env.TOKEN).toBeUndefined()
    const implicit = store.instance("claude")
    expect(implicit?.driver).toBe("claude")
    expect(implicit?.enabled).toBe(true)
    expect(implicit?.entry).toBeUndefined()
    expect(store.instances().map((d) => d.instanceId)).toContain("claude")
    rmSync(dir, { recursive: true, force: true })
  })
})

describe("instance probes and reconciliation", () => {
  function harness() {
    const dir = freshDir()
    const dataDir = freshDir()
    const store = createProviderSettingsStore({ dir, homeDir: dir })
    const versionCalls: string[] = []
    const registry = createProviderRegistry({
      settings: store,
      env: { PATH: "" },
      dataDir,
      modelManifest: undefined,
      versionProbe: async (command) => {
        versionCalls.push(command)
        return { kind: "ok", version: command.startsWith("codex") ? "0.156.0" : "2.1.300" }
      },
    })
    return { dir, dataDir, store, registry, versionCalls }
  }

  it("probes two instances of the same driver with independent states", async () => {
    const { dir, store, registry, versionCalls } = harness()
    store.applyMutation({
      operation: "create",
      instanceId: "claude_personal",
      instance: { driver: "claude", config: { binaryPath: "claude-personal-bin" } },
    })
    registry.registerProbe("claude", authedProbe("default-account"))
    registry.registerProbe("claude_personal", authedProbe("personal-account"))
    const statuses = await registry.list()
    const byInstance = new Map(statuses.map((s) => [s.instanceId, s]))
    expect(byInstance.get("claude")?.message).toBe("default-account")
    expect(byInstance.get("claude_personal")?.message).toBe("personal-account")
    expect(byInstance.get("claude_personal")?.id).toBe("claude")
    expect(byInstance.get("claude_personal")?.continuationKey).toMatch(/^claude:home:/)
    expect(versionCalls).toContain("claude-personal-bin")
    rmSync(dir, { recursive: true, force: true })
  })

  it("does not probe a disabled instance and does not affect the others", async () => {
    const { dir, store, registry, versionCalls } = harness()
    store.applyMutation({
      operation: "create",
      instanceId: "claude_off",
      instance: { driver: "claude", enabled: false, config: { binaryPath: "off-bin" } },
    })
    registry.registerProbe("claude", authedProbe())
    registry.registerProbe("claude_off", authedProbe())
    const statuses = await registry.list()
    const off = statuses.find((s) => s.instanceId === "claude_off")
    expect(off?.enabled).toBe(false)
    expect(off?.message).toContain("desactivado")
    expect(versionCalls).not.toContain("off-bin")
    expect(versionCalls).toContain("claude")
    rmSync(dir, { recursive: true, force: true })
  })

  it("runs at most two distinct-instance probes at once and dedupes the same instance", async () => {
    const dir = freshDir()
    const store = createProviderSettingsStore({ dir, homeDir: dir })
    store.applyMutation({
      operation: "upsert",
      instanceId: "claude",
      instance: { driver: "claude", enabled: false },
    })
    store.applyMutation({
      operation: "upsert",
      instanceId: "codex",
      instance: { driver: "codex", enabled: false },
    })
    for (const id of ["claude_a", "claude_b", "claude_c"]) {
      store.applyMutation({
        operation: "create",
        instanceId: id,
        instance: { driver: "claude", config: { binaryPath: `${id}-bin` } },
      })
    }
    let active = 0
    let peak = 0
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate
    })
    const authCalls = new Map<string, number>()
    const blockingProbeFor = (id: string): ProviderProbe => ({
      probeAuth: async () => {
        authCalls.set(id, (authCalls.get(id) ?? 0) + 1)
        active += 1
        peak = Math.max(peak, active)
        await gate
        active -= 1
        return { status: "authenticated" }
      },
      probeModels: async () => [],
    })
    const registry = createProviderRegistry({
      settings: store,
      env: { PATH: "" },
      versionProbe: async () => ({ kind: "ok", version: "2.1.300" }),
    })
    for (const id of ["claude_a", "claude_b", "claude_c"]) {
      registry.registerProbe(id, blockingProbeFor(id))
    }
    const all = registry.refresh()
    const deduped = registry.refresh("claude_a")
    await new Promise((resolveWait) => setTimeout(resolveWait, 100))
    expect(active).toBeLessThanOrEqual(2)
    release?.()
    await Promise.all([all, deduped])
    expect(peak).toBeLessThanOrEqual(2)
    expect(peak).toBe(2)
    expect(authCalls.get("claude_a")).toBe(1)
    rmSync(dir, { recursive: true, force: true })
  })

  it("updates name and color without probing, and reprobes on execution changes", async () => {
    const { dir, store, registry, versionCalls } = harness()
    registry.registerProbe("claude", authedProbe())
    await registry.list()
    const afterList = versionCalls.length
    const notified: string[] = []
    registry.subscribeStatus((status) => notified.push(status.instanceId))
    store.applyMutation({
      operation: "upsert",
      instanceId: "claude",
      instance: { driver: "claude", displayName: "Claude renombrado", accentColor: "#123456" },
    })
    await registry.reconcile()
    expect(versionCalls.length).toBe(afterList)
    const renamed = (await registry.list()).find((s) => s.instanceId === "claude")
    expect(renamed?.displayName).toBe("Claude renombrado")
    expect(renamed?.accentColor).toBe("#123456")
    expect(notified).toContain("claude")
    store.applyMutation({
      operation: "upsert",
      instanceId: "claude",
      instance: {
        driver: "claude",
        displayName: "Claude renombrado",
        environment: [{ name: "EXTRA", sensitive: false, value: "1" }],
      },
    })
    await registry.reconcile()
    expect(versionCalls.length).toBeGreaterThan(afterList)
    rmSync(dir, { recursive: true, force: true })
  })

  it("removing an instance drops its state, last-good file and secrets", async () => {
    const { dir, dataDir, store, registry } = harness()
    store.applyMutation({
      operation: "create",
      instanceId: "claude_temp",
      instance: {
        driver: "claude",
        config: { binaryPath: "temp-bin" },
        environment: [{ name: "TOKEN", sensitive: true }],
      },
    })
    store.setSecrets({ instances: { claude_temp: { TOKEN: "gone" } }, providers: {} })
    registry.registerProbe("claude_temp", authedProbe())
    await registry.list()
    expect(readdirSync(join(dataDir, "model-catalog", "last-good"))).toContain("claude_temp.json")
    store.applyMutation({ operation: "remove", instanceId: "claude_temp" })
    await registry.reconcile()
    const statuses = await registry.list()
    expect(statuses.some((s) => s.instanceId === "claude_temp")).toBe(false)
    expect(readdirSync(join(dataDir, "model-catalog", "last-good"))).not.toContain(
      "claude_temp.json",
    )
    expect(store.runtime("claude_temp", {}).env.TOKEN).toBeUndefined()
    rmSync(dir, { recursive: true, force: true })
    rmSync(dataDir, { recursive: true, force: true })
  })

  it("rejects refresh of an unknown instance without probing", async () => {
    const { dir, registry, versionCalls } = harness()
    await expect(registry.refresh("claude_missing")).rejects.toThrow()
    expect(versionCalls).toEqual([])
    rmSync(dir, { recursive: true, force: true })
  })

  it("never exceeds two simultaneous probes when a new call races a freed slot", async () => {
    const dir = freshDir()
    const store = createProviderSettingsStore({ dir, homeDir: dir })
    store.applyMutation({
      operation: "upsert",
      instanceId: "claude",
      instance: { driver: "claude", enabled: false },
    })
    store.applyMutation({
      operation: "upsert",
      instanceId: "codex",
      instance: { driver: "codex", enabled: false },
    })
    const ids = ["slot_a", "slot_b", "slot_c", "slot_e"]
    for (const id of ids) {
      store.applyMutation({
        operation: "create",
        instanceId: id,
        instance: { driver: "claude", config: { binaryPath: `${id}-bin` } },
      })
    }
    let active = 0
    let peak = 0
    const authCalls = new Map<string, number>()
    const deferred = () => {
      let release: (() => void) | undefined
      const promise = new Promise<void>((resolveGate) => {
        release = resolveGate
      })
      return {
        promise,
        release: () => release?.(),
      }
    }
    const gateA = deferred()
    const gateB = deferred()
    const gateBModels = deferred()
    const gateC = deferred()
    const gateE = deferred()
    let pendingE: Promise<unknown> | undefined
    const gatedAuth =
      (id: string, gate: { promise: Promise<void> }): ProviderProbe["probeAuth"] =>
      async () => {
        authCalls.set(id, (authCalls.get(id) ?? 0) + 1)
        active += 1
        peak = Math.max(peak, active)
        await gate.promise
        active -= 1
        return { status: "authenticated" }
      }
    const registry = createProviderRegistry({
      settings: store,
      env: { PATH: "" },
      versionProbe: async () => ({ kind: "ok", version: "2.1.300" }),
    })
    registry.registerProbe("slot_a", {
      probeAuth: gatedAuth("slot_a", gateA),
      probeModels: async () => [],
    })
    registry.registerProbe("slot_b", {
      probeAuth: gatedAuth("slot_b", gateB),
      probeModels: async () => {
        await gateBModels.promise
        for (let hop = 0; hop < 4; hop += 1) await Promise.resolve()
        pendingE = registry.refresh("slot_e")
        return []
      },
    })
    registry.registerProbe("slot_c", {
      probeAuth: gatedAuth("slot_c", gateC),
      probeModels: async () => [],
    })
    registry.registerProbe("slot_e", {
      probeAuth: gatedAuth("slot_e", gateE),
      probeModels: async () => [],
    })
    const pendingA = registry.refresh("slot_a")
    const pendingB = registry.refresh("slot_b")
    const pendingC = registry.refresh("slot_c")
    for (let i = 0; i < 200 && (authCalls.get("slot_a") ?? 0) < 1; i += 1) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 5))
    }
    for (let i = 0; i < 200 && (authCalls.get("slot_b") ?? 0) < 1; i += 1) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 5))
    }
    expect(authCalls.get("slot_a")).toBe(1)
    expect(authCalls.get("slot_b")).toBe(1)
    expect(authCalls.has("slot_c")).toBe(false)
    gateA.release()
    gateBModels.release()
    for (let i = 0; i < 200 && (authCalls.get("slot_e") ?? 0) < 1; i += 1) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 5))
    }
    expect(authCalls.get("slot_e")).toBe(1)
    await new Promise((resolveWait) => setTimeout(resolveWait, 50))
    const enteredC = authCalls.has("slot_c")
    const peakBeforeRelease = peak
    gateB.release()
    gateC.release()
    gateE.release()
    await Promise.allSettled([
      pendingA,
      pendingB,
      pendingC,
      ...(pendingE === undefined ? [] : [pendingE]),
    ])
    expect(enteredC).toBe(false)
    expect(peakBeforeRelease).toBeLessThanOrEqual(2)
    expect(peak).toBeLessThanOrEqual(2)
    for (const id of ids) expect(authCalls.get(id)).toBe(1)
    rmSync(dir, { recursive: true, force: true })
  })

  it("discards a probe that completes after its instance was removed", async () => {
    const { dir, dataDir, store, registry, versionCalls } = harness()
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate
    })
    let entered = false
    registry.registerProbe("claude_race", {
      probeAuth: async () => {
        entered = true
        await gate
        return { status: "authenticated" }
      },
      probeModels: async () => [],
    })
    store.applyMutation({
      operation: "create",
      instanceId: "claude_race",
      instance: { driver: "claude", config: { binaryPath: "race-bin" } },
    })
    for (let i = 0; i < 100 && !entered; i += 1) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 10))
    }
    expect(entered).toBe(true)
    store.applyMutation({ operation: "remove", instanceId: "claude_race" })
    await registry.reconcile()
    release?.()
    await new Promise((resolveWait) => setTimeout(resolveWait, 50))
    const lastGoodDir = join(dataDir, "model-catalog", "last-good")
    let files: string[] = []
    try {
      files = readdirSync(lastGoodDir)
    } catch {
      files = []
    }
    expect(files).not.toContain("claude_race.json")
    const statuses = await registry.list()
    expect(statuses.some((s) => s.instanceId === "claude_race")).toBe(false)
    expect(versionCalls.filter((command) => command === "race-bin")).toHaveLength(1)
    rmSync(dir, { recursive: true, force: true })
    rmSync(dataDir, { recursive: true, force: true })
  })

  it("keeps the settings file untouched when only reading", () => {
    const dir = freshDir()
    const store = createProviderSettingsStore({ dir, homeDir: dir })
    store.view()
    store.instances()
    expect(readdirSync(dir)).toEqual([])
    mkdirSync(join(dir, "exists"), { recursive: true })
    rmSync(dir, { recursive: true, force: true })
  })
})
