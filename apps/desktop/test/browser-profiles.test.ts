import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { META_ORIGINS, TIKTOK_ORIGINS } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { clientPartitionName, clientStorageName } from "../src/browser-policy.ts"
import { createBrowserProfiles } from "../src/browser-profiles.ts"

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-profiles-"))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function launch(failClear = false) {
  const calls: string[] = []
  const profiles = createBrowserProfiles({
    filePath: join(dir, "browser-profiles.json"),
    partitionsDir: join(dir, "Partitions"),
    sessionOf: (partition) => ({
      clearStorageData: async () => {
        if (failClear) throw new Error("locked")
        calls.push(`storage ${partition}`)
      },
      clearData: async () => {
        calls.push(`data ${partition}`)
      },
      clearAuthCache: async () => {
        calls.push(`auth ${partition}`)
      },
    }),
    closeView: async (clientId) => {
      calls.push(`close ${clientId}`)
    },
    forgetAccesses: async (clientId) => {
      calls.push(`forget ${clientId}`)
    },
  })
  return { profiles, calls }
}

function storedProfile(clientId: string): string {
  const folder = join(dir, "Partitions", clientStorageName(clientId))
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, "Cookies"), "data")
  return folder
}

const cleared = (clientId: string): readonly string[] =>
  ["storage", "data", "auth"].map((kind) => `${kind} ${clientPartitionName(clientId)}`)

describe("the browser profiles of the clients", () => {
  it("allows nothing until Meta is enabled for that client, and remembers it", async () => {
    const { profiles } = launch()
    expect(profiles.allowedOrigins("a")).toEqual([])
    expect(profiles.refusal("a")).toContain("no tiene activado Meta ni TikTok")

    await expect(profiles.run({ operation: "enable_meta", clientId: "a" })).resolves.toEqual({
      ok: true,
      profile: { metaEnabled: true, tiktokEnabled: false, restartNeeded: false },
    })

    const next = launch().profiles
    expect(next.allowedOrigins("a")).toEqual(META_ORIGINS)
    expect(next.refusal("a")).toBeUndefined()
    expect(next.allowedOrigins("b")).toEqual([])
  })

  it("opens TikTok only with its own permission, and Meta only with its own", async () => {
    const { profiles, calls } = launch()
    await profiles.run({ operation: "enable_tiktok", clientId: "a" })
    expect(profiles.allowedOrigins("a")).toEqual(TIKTOK_ORIGINS)
    expect(profiles.refusal("a")).toBeUndefined()
    expect(profiles.startUrl("a")).toBe("https://www.tiktok.com/")
    await profiles.run({ operation: "enable_meta", clientId: "b" })
    expect(profiles.allowedOrigins("b")).toEqual(META_ORIGINS)
    await profiles.run({ operation: "enable_meta", clientId: "a" })
    expect(profiles.startUrl("a")).toBe("https://business.facebook.com/")
    await profiles.run({ operation: "disable_tiktok", clientId: "a" })
    expect(launch().profiles.allowedOrigins("a")).toEqual(META_ORIGINS)
    expect(calls).toEqual(["close a"])
  })

  it("keeps working with a file saved before TikTok existed", () => {
    writeFileSync(join(dir, "browser-profiles.json"), '{"version":1,"meta":["a"],"deleting":["b"]}')
    const { profiles } = launch()
    expect(profiles.allowedOrigins("a")).toEqual(META_ORIGINS)
    expect(profiles.refusal("b")).toContain("Reinicia Aivora")
  })

  it("closes the open browser when Meta is disabled and keeps the session", async () => {
    const { profiles, calls } = launch()
    await profiles.run({ operation: "enable_meta", clientId: "a" })
    await profiles.run({ operation: "disable_meta", clientId: "a" })
    expect(profiles.allowedOrigins("a")).toEqual([])
    expect(calls).toEqual(["close a"])
  })

  it("closes the session of one client only and keeps Meta enabled", async () => {
    const { profiles, calls } = launch()
    await profiles.run({ operation: "enable_meta", clientId: "a" })
    await profiles.run({ operation: "close_session", clientId: "a" })
    expect(calls).toEqual(["close a", ...cleared("a")])
    expect(profiles.allowedOrigins("a")).toEqual(META_ORIGINS)
  })

  it("removes the folder at once when the profile was not used in this run", async () => {
    const folder = storedProfile("a")
    const other = storedProfile("b")
    const { profiles, calls } = launch()
    await expect(profiles.run({ operation: "delete", clientId: "a" })).resolves.toEqual({
      ok: true,
      profile: { metaEnabled: false, tiktokEnabled: false, restartNeeded: false },
    })
    expect(calls).toEqual(["close a", "forget a"])
    expect(existsSync(folder)).toBe(false)
    expect(existsSync(other)).toBe(true)
    expect(readFileSync(join(dir, "browser-profiles.json"), "utf8")).not.toContain('"a"')
  })

  it("clears a used profile, blocks it and removes its folder on the next start", async () => {
    const folder = storedProfile("a")
    const { profiles, calls } = launch()
    await profiles.run({ operation: "enable_meta", clientId: "a" })
    profiles.partition("a")
    await expect(profiles.run({ operation: "delete", clientId: "a" })).resolves.toEqual({
      ok: true,
      profile: { metaEnabled: false, tiktokEnabled: false, restartNeeded: true },
    })
    expect(calls).toEqual(["close a", "forget a", ...cleared("a")])
    expect(profiles.allowedOrigins("a")).toEqual([])
    expect(profiles.refusal("a")).toContain("Reinicia Aivora")
    expect(() => profiles.partition("a")).toThrow()
    await expect(profiles.run({ operation: "enable_meta", clientId: "a" })).resolves.toMatchObject({
      ok: false,
    })

    const { profiles: next, calls: nextCalls } = launch()
    await next.finishDeletions()
    expect(nextCalls).toEqual(["forget a"])
    expect(existsSync(folder)).toBe(false)
    await expect(next.run({ operation: "enable_meta", clientId: "a" })).resolves.toMatchObject({
      ok: true,
    })
  })

  it("still removes the profile on the next start when clearing it fails", async () => {
    const folder = storedProfile("a")
    const { profiles } = launch(true)
    profiles.partition("a")
    await expect(profiles.run({ operation: "delete", clientId: "a" })).resolves.toMatchObject({
      ok: false,
    })
    await launch().profiles.finishDeletions()
    expect(existsSync(folder)).toBe(false)
  })

  it("refuses a malformed command and a damaged file enables nothing", async () => {
    writeFileSync(join(dir, "browser-profiles.json"), '{"meta":["../a"],"deleting":[]}')
    const { profiles, calls } = launch()
    expect(profiles.allowedOrigins("../a")).toEqual([])
    for (const command of [
      undefined,
      { operation: "delete" },
      { operation: "delete", clientId: "../a" },
      { operation: "read_cookies", clientId: "a" },
    ]) {
      await expect(profiles.run(command)).resolves.toMatchObject({ ok: false })
    }
    expect(calls).toEqual([])
  })
})
