import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import type { ProviderStatus } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createAuditLog } from "../src/audit-log.ts"
import {
  createManagedPrograms,
  createProviderSetup,
  type ProviderSetupOptions,
} from "../src/provider-setup/provider-setup.ts"
import { answerProviderSetupChange } from "../src/provider-setup/routes.ts"
import { createProviderSettingsStore } from "../src/providers/settings-store.ts"

vi.mock("node:os", async (original) => {
  const os = await original<typeof import("node:os")>()
  return { ...os, homedir: vi.fn(os.homedir) }
})

const PROGRAM = Buffer.from("program")
const SHA = createHash("sha256").update(PROGRAM).digest("hex")
const target = `${process.platform}-${process.arch}`
const file = process.platform === "win32" ? "claude.exe" : "claude"

let dir: string
let latest: string
let sha256: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-setup-"))
  latest = "2.1.1"
  sha256 = SHA
  vi.mocked(homedir).mockReturnValue(join(dir, "home"))
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

const site = (async (input: string) => {
  const url = String(input)
  if (url.includes("openai")) return new Response(null, { status: 404 })
  if (url.endsWith("/latest")) return new Response(latest)
  if (url.endsWith("/manifest.json")) {
    return Response.json({
      version: latest,
      platforms: { [target]: { checksum: sha256, size: PROGRAM.length } },
    })
  }
  return new Response(PROGRAM)
}) as typeof fetch

function setup(changes: Partial<ProviderSetupOptions> = {}) {
  const env = { PATH: join(dir, "path"), LOCALAPPDATA: dir, APPDATA: dir }
  const programs = createManagedPrograms(dir)
  const settings = createProviderSettingsStore({ dir, locate: programs.locate })
  const listeners: ((status: ProviderStatus) => void)[] = []
  const refresh = vi.fn(async () => [])
  const retire = vi.fn()
  const service = createProviderSetup(
    {
      dir,
      env,
      settings,
      registry: {
        descriptors: () => settings.instances(),
        refresh,
        subscribeStatus: (listener) => {
          listeners.push(listener)
          return () => undefined
        },
      },
      retire,
      busy: () => false,
      fetch: site,
      probe: async (program) => ({
        kind: "ok",
        version: /\d+\.\d+\.\d+/.exec(program.slice(dir.length))?.[0] ?? null,
      }),
      ...changes,
    },
    programs,
  )
  const claude = () => service.status()[0]
  const settled = () =>
    vi.waitFor(() => {
      expect(claude()?.task).toBeUndefined()
      expect(claude()?.checking).toBe(false)
    })
  const seen = (version: string) => {
    for (const listener of listeners) {
      listener({ id: "claude", instanceId: "claude", version } as ProviderStatus)
    }
  }
  return { service, settings, env, claude, settled, seen, refresh, retire }
}

function ownCopy(folder: string): string {
  const program = join(folder, file)
  mkdirSync(folder, { recursive: true })
  writeFileSync(program, "own")
  chmodSync(program, 0o755)
  return program
}

const install = { action: "install", driver: "claude" } as const
const update = { action: "update", driver: "claude" } as const

describe("installing a missing provider", () => {
  it("puts it in Aivora's folder and makes it the one that runs", async () => {
    const { service, settings, env, claude, settled, refresh, retire } = setup()
    expect(claude()).toMatchObject({ state: "missing", source: "downloads.claude.ai" })
    expect(service.change(install)).toBe(true)
    expect(service.change(install)).toBe(false)
    await settled()
    expect(claude()).toMatchObject({ state: "installed", origin: "managed", version: "2.1.1" })
    const runtime = settings.runtime("claude", env)
    expect(runtime.command).toBe(join(dir, "suites", "claude", "2.1.1", file))
    expect(runtime.env.DISABLE_UPDATES).toBe("1")
    expect(refresh).toHaveBeenCalledWith("claude")
    expect(retire).toHaveBeenCalledWith("claude")
  })

  it("keeps nothing after a wrong checksum, a broken program or a cancellation", async () => {
    sha256 = "0".repeat(64)
    const wrong = setup()
    wrong.service.change(install)
    await wrong.settled()
    expect(wrong.claude()).toMatchObject({ state: "missing" })
    expect(wrong.claude()?.error).toContain("no coincide")

    sha256 = SHA
    const broken = setup({ probe: async () => ({ kind: "failed", timedOut: false }) })
    broken.service.change(install)
    await broken.settled()
    expect(broken.claude()?.error).toContain("no arranca")

    const cancelled = setup()
    cancelled.service.change(install)
    expect(cancelled.service.change({ action: "cancel", driver: "claude" })).toBe(true)
    await cancelled.settled()
    expect(cancelled.claude()?.state).toBe("missing")
    expect(cancelled.claude()?.error).toBeUndefined()
    expect(existsSync(join(dir, "suites", "claude", "2.1.1"))).toBe(false)
  })

  it("says when a device has no official build", () => {
    const { service, claude } = setup({ target: "linux-ia32" })
    expect(claude()).toMatchObject({ state: "unsupported", device: "linux-ia32" })
    expect(service.change(install)).toBe(false)
  })
})

describe("updating Aivora's copy", () => {
  it("keeps the previous one and returns to it when the new one fails", async () => {
    let busy = false
    const { service, claude, settled } = setup({ busy: () => busy })
    service.change(install)
    await settled()
    latest = "2.1.2"
    service.change({ action: "check", driver: "claude" })
    await settled()
    expect(claude()).toMatchObject({ version: "2.1.1", latest: "2.1.2", canUpdate: true })

    busy = true
    service.change(update)
    await settled()
    expect(claude()?.error).toContain("conversación en marcha")
    busy = false

    sha256 = "0".repeat(64)
    service.change(update)
    await settled()
    expect(claude()).toMatchObject({ version: "2.1.1", latest: "2.1.2" })
    expect(claude()?.error).toContain("Sigues con la versión 2.1.1")

    sha256 = SHA
    service.change(update)
    await settled()
    expect(claude()).toMatchObject({ version: "2.1.2" })
    expect(claude()?.latest).toBeUndefined()
    expect(existsSync(join(dir, "suites", "claude", "2.1.1", file))).toBe(true)
  })
})

describe("a copy the user already has", () => {
  it("comes first, also outside the PATH, and is never installed again", async () => {
    const { service, settings, env, claude, settled } = setup()
    service.change(install)
    await settled()
    const usual = ownCopy(join(dir, "home", ".local", "bin"))
    expect(settings.runtime("claude", env).command).toBe(usual)
    expect(settings.runtime("claude", env).env.DISABLE_UPDATES).toBeUndefined()
    expect(claude()).toMatchObject({ state: "installed", origin: "own" })
    expect(service.change(install)).toBe(false)
    ownCopy(join(dir, "path"))
    expect(settings.runtime("claude", env).command).toBe("claude")
  })

  it("is not touched when its origin is unknown", () => {
    ownCopy(join(dir, "path"))
    const run = vi.fn(async () => 0)
    const { service, claude } = setup({ update: run })
    expect(claude()).toMatchObject({ origin: "own", canUpdate: false })
    expect(service.change(update)).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it.runIf(process.platform === "win32")("uses its own updater", async () => {
    const program = ownCopy(join(dir, "home", ".local", "bin"))
    const run = vi.fn(async () => 0)
    const { service, claude, settled, seen } = setup({ update: run })
    seen("2.1.0")
    service.change({ action: "check", driver: "claude" })
    await settled()
    expect(claude()).toMatchObject({ version: "2.1.0", latest: "2.1.1", canUpdate: true })
    service.change(update)
    expect(service.change({ action: "cancel", driver: "claude" })).toBe(false)
    await settled()
    expect(run).toHaveBeenCalledWith(program, ["update"], expect.anything())
    expect(claude()?.error).toContain("sin cambiar de versión")
    expect(claude()?.latest).toBeUndefined()
  })
})

describe("signing in", () => {
  it("shows the provider's page, passes the code on and checks the provider again", async () => {
    ownCopy(join(dir, "path"))
    let finish: () => void = () => undefined
    const sendCode = vi.fn(() => finish())
    const { service, claude, settled, refresh } = setup({
      signIn: ({ onUrl }) => {
        onUrl("https://claude.com/a")
        return { done: new Promise<void>((resolve) => (finish = resolve)), sendCode }
      },
    })
    expect(service.change({ action: "code", driver: "claude", code: "early" })).toBe(false)
    service.change({ action: "sign-in", driver: "claude", instanceId: "claude" })
    expect(claude()).toMatchObject({
      task: "sign-in",
      instanceId: "claude",
      signInUrl: "https://claude.com/a",
    })
    expect(service.change({ action: "code", driver: "claude", code: "once" })).toBe(true)
    await settled()
    expect(sendCode).toHaveBeenCalledExactlyOnceWith("once")
    expect(refresh).toHaveBeenCalledWith("claude")
    expect(service.change({ action: "sign-in", driver: "claude", instanceId: "codex" })).toBe(false)
  })
})

describe("the route", () => {
  it("refuses unknown requests and records the consent", async () => {
    const { service, settled } = setup()
    const audit = createAuditLog()
    const surface = { service, audit }
    for (const body of ["", "{}", '{"action":"install","driver":"gemini"}']) {
      expect(answerProviderSetupChange(surface, body).status).toBe(400)
    }
    expect(answerProviderSetupChange(surface, JSON.stringify(install)).status).toBe(200)
    expect(audit.records()).toMatchObject([
      { event: "capability.consent", id: "provider-claude", actor: "user" },
    ])
    await settled()
  })
})
