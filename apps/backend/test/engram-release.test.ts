import { describe, expect, it } from "vitest"

import { fetchOfficial } from "../src/managed-install.ts"
import { engramEnvironment } from "../src/memory/engram-engine.ts"
import { ENGRAM_PINS, officialRelease, pinnedRelease } from "../src/memory/engram-release.ts"
import { releaseSite } from "./lib/engram.ts"

const signal = new AbortController().signal

describe("the pinned Engram", () => {
  it("covers the three systems on both processors from the official repository", () => {
    const targets = ["win32", "darwin", "linux"].flatMap((os) => [`${os}-x64`, `${os}-arm64`])
    expect(Object.keys(ENGRAM_PINS.targets).sort()).toEqual([...targets].sort())
    for (const target of targets) {
      const artifact = pinnedRelease(target)?.artifact
      expect(artifact?.url).toMatch(
        /^https:\/\/github\.com\/Gentleman-Programming\/engram\/releases\/download\/v3\.8\.0\/engram_3\.8\.0_(windows|darwin|linux)_(amd64|arm64)\.(zip|tar\.gz)$/,
      )
      expect(artifact?.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(artifact?.bytes).toBeGreaterThan(0)
    }
    expect(pinnedRelease("freebsd-x64")).toBeUndefined()
  })
})

describe("a published Engram", () => {
  it("takes the version, the size and the checksum from the official release", async () => {
    const { site, urls } = releaseSite()
    const release = await officialRelease("linux-x64", { fetch: site, signal })
    expect(release).toMatchObject({ version: "1.1.0", artifact: { bytes: 14 } })
    expect(urls.map((url) => new URL(url).host)).toEqual(["api.github.com", "github.com"])
  })

  it.each([{ tag: "pi-v1.1.0" }, { tag: "v1.1.0-rc.1" }, { sha256: "none" }])(
    "refuses a release it cannot verify: %o",
    async (changes) => {
      const { site } = releaseSite(changes)
      await expect(officialRelease("linux-x64", { fetch: site, signal })).rejects.toThrow()
    },
  )
})

describe("a redirect", () => {
  const redirect = (location: string) =>
    (async (url: string) =>
      url === "https://github.com/a"
        ? new Response(null, { status: 302, headers: { location } })
        : new Response("file")) as typeof fetch
  const options = (location: string) => ({
    fetch: redirect(location),
    signal,
    redirectHosts: ["files.example.test"],
  })

  it("is followed only over https to a known host", async () => {
    const url = "https://github.com/a"
    const answer = await fetchOfficial(url, options("https://files.example.test/b"))
    expect(await answer.text()).toBe("file")
    for (const other of ["http://files.example.test/b", "https://other.example.test/b"]) {
      await expect(fetchOfficial(url, options(other))).rejects.toThrow()
    }
  })
})

describe("the environment of Engram", () => {
  it("receives a private home and nothing of the user", () => {
    const env = engramEnvironment(
      {
        SystemRoot: "C:\\Windows",
        USERPROFILE: "C:\\Users\\person",
        ENGRAM_PORT: "7437",
        ENGRAM_CLOUD_AUTOSYNC: "1",
        ENGRAM_CLOUD_TOKEN: "secret",
        GITHUB_TOKEN: "secret",
      },
      "/private",
      "/private/store",
    )
    expect(env).toMatchObject({
      SystemRoot: "C:\\Windows",
      USERPROFILE: "/private",
      HOME: "/private",
      ENGRAM_DATA_DIR: "/private/store",
      ENGRAM_NO_UPDATE_CHECK: "1",
    })
    expect(Object.keys(env).filter((name) => /CLOUD|TOKEN|PORT/.test(name))).toEqual([])
  })
})
