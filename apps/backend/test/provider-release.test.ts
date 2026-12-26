import { describe, expect, it } from "vitest"

import { ownUpdate } from "../src/provider-setup/own-copy.ts"
import { latestRelease, PROVIDER_TARGETS } from "../src/provider-setup/provider-release.ts"
import { signInUrl } from "../src/provider-setup/provider-sign-in.ts"

const signal = new AbortController().signal
const SHA = "a".repeat(64)

function site(answers: Readonly<Record<string, string>>): typeof fetch {
  return (async (url: string) => {
    const found = Object.entries(answers).find(([end]) => url.endsWith(end))
    return found === undefined ? new Response(null, { status: 404 }) : new Response(found[1])
  }) as typeof fetch
}

const manifest = (platforms: unknown, version = "2.1.356") => JSON.stringify({ version, platforms })
const claude = (body: string) =>
  site({ "claude-code-releases/latest": "2.1.356\n", "2.1.356/manifest.json": body })
const codex = (sums: string, tag = "rust-v0.179.0") =>
  site({
    "releases/latest": JSON.stringify({
      tag_name: tag,
      assets: [{ name: "codex-package-aarch64-apple-darwin.tar.gz", size: 7 }],
    }),
    "codex-package_SHA256SUMS": sums,
  })

describe("the official releases", () => {
  it("covers the three systems on both processors", () => {
    const targets = ["win32", "darwin", "linux"].flatMap((os) => [`${os}-x64`, `${os}-arm64`])
    expect([...PROVIDER_TARGETS].sort()).toEqual(targets.sort())
  })

  it("takes the version, the size and the checksum that each publisher declares", async () => {
    const body = manifest({ "win32-x64": { checksum: SHA, size: 9 } })
    expect(await latestRelease("claude", "win32-x64", { fetch: claude(body), signal })).toEqual({
      version: "2.1.356",
      artifact: {
        path: ".",
        url: "https://downloads.claude.ai/claude-code-releases/2.1.356/win32-x64/claude.exe",
        sha256: SHA,
        bytes: 9,
      },
    })
    const sums = `${"b".repeat(64)}  other.tar.gz\n${SHA}  codex-package-aarch64-apple-darwin.tar.gz\n`
    expect(await latestRelease("codex", "darwin-arm64", { fetch: codex(sums), signal })).toEqual({
      version: "0.179.0",
      artifact: {
        path: ".",
        url: "https://github.com/openai/codex/releases/download/rust-v0.179.0/codex-package-aarch64-apple-darwin.tar.gz",
        sha256: SHA,
        bytes: 7,
      },
    })
  })

  it("refuses a release it cannot verify", async () => {
    const good = { "win32-x64": { checksum: SHA, size: 9 } }
    for (const body of [
      manifest({}),
      manifest({ "win32-x64": { checksum: "no", size: 9 } }),
      manifest({ "win32-x64": { checksum: SHA } }),
      manifest(good, "2.1.355"),
    ]) {
      await expect(
        latestRelease("claude", "win32-x64", { fetch: claude(body), signal }),
      ).rejects.toThrow("no se pudo verificar")
    }
    for (const fetch of [codex(""), codex("", "rust-v0.180.0-alpha.1")]) {
      await expect(latestRelease("codex", "darwin-arm64", { fetch, signal })).rejects.toThrow()
    }
  })
})

describe("the user's own copy", () => {
  const update = (driver: "claude" | "codex", path: string, real = path) =>
    ownUpdate(driver, path, () => real)

  it("uses the provider's updater only for the official installers", () => {
    expect(update("claude", "C:\\Users\\a\\.local\\bin\\claude.exe").automatic).toBe(true)
    expect(
      update("claude", "/home/a/.local/bin/claude", "/home/a/.local/share/claude/versions/2.1.3"),
    ).toMatchObject({ automatic: true, command: "claude update" })
    expect(
      update("codex", "/x/codex", "/Users/a/.codex/packages/standalone/releases/1/bin/codex"),
    ).toEqual({ automatic: true, command: "codex update", env: { CODEX_HOME: "/Users/a/.codex" } })
  })

  it("says how to update the others", () => {
    expect(
      update("codex", "/opt/homebrew/bin/codex", "/opt/homebrew/Caskroom/codex/1/codex"),
    ).toEqual({ automatic: false, command: "brew upgrade --cask codex" })
    expect(update("claude", "C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd")).toEqual({
      automatic: false,
      command: "npm install -g @anthropic-ai/claude-code@latest",
    })
    expect(update("claude", "/opt/tools/claude")).toEqual({ automatic: false })
  })
})

describe("the sign-in page", () => {
  it("is read only when complete and only from the provider", () => {
    const url = "https://claude.com/oauth/authorize?code=true"
    expect(signInUrl("claude", `visit: ${url}`)).toBeUndefined()
    expect(signInUrl("claude", `visit: \u001b[36m${url}\u001b[39m\n`)).toBe(url)
    expect(signInUrl("claude", "https://claude.com.evil.test/a\n")).toBeUndefined()
    expect(signInUrl("codex", "at http://localhost:1455.\n\nhttps://auth.openai.com/a\n")).toBe(
      "https://auth.openai.com/a",
    )
  })
})
