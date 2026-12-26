import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join, normalize } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { DEMO_AGENT_SCRIPT, findOnPath, resolveAgentEnv } from "../lib/stack.mjs"

/**
 * Which agent the dev stack (and the smoke script) actually starts, and the one log line that says
 * so.
 *
 * The resolution is a decision the owner has to be able to predict and to read back: a named
 * command always wins, an ACP CLI installed on the machine is preferred over the demo peer, and a
 * fallback to the scripted peer is announced as a demo. Nothing here spawns an agent — the lookup
 * is injected — so these cases pin the order itself, not the machine's PATH.
 */

const OPENCODE = "/home/someone/.opencode/bin/opencode"

const scratchDirs = []

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "aivora-agent-resolution-"))
  scratchDirs.push(dir)
  return dir
}

function resolve(env, { find = () => undefined } = {}) {
  const lines = []
  const resolved = resolveAgentEnv(env, { log: (line) => lines.push(line), find })
  return { ...resolved, lines }
}

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("the dev stack resolves which agent to start", () => {
  it("starts the command the owner named, and says that it is his", () => {
    const { source, env, lines } = resolve({ AIVORA_AGENT_COMMAND: "/usr/local/bin/codex-acp" })

    expect(source).toBe("named")
    // Nothing is overridden: the owner's command and its own arguments travel untouched.
    expect(env).toEqual({})
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain("/usr/local/bin/codex-acp")
    expect(lines[0]).toContain("AIVORA_AGENT_COMMAND")
    expect(lines[0]).not.toContain("demo")
  })

  it("keeps a named command's own arguments rather than inventing any", () => {
    const { source, env } = resolve({
      AIVORA_AGENT_COMMAND: "/usr/local/bin/codex-acp",
      AIVORA_AGENT_ARGS: '["--acp"]',
    })

    expect(source).toBe("named")
    expect(env).toEqual({})
  })

  it("prefers an installed ACP CLI over the demo peer, and says it is a real CLI", () => {
    const looked = []
    const { source, env, lines } = resolve(
      {},
      {
        find: (name) => {
          looked.push(name)
          return name === "opencode" ? OPENCODE : undefined
        },
      },
    )

    expect(looked).toEqual(["opencode"])
    expect(source).toBe("acp-cli")
    expect(env).toEqual({ AIVORA_AGENT_COMMAND: OPENCODE, AIVORA_AGENT_ARGS: '["acp"]' })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain("opencode acp")
    expect(lines[0]).not.toContain("demo")
  })

  it("falls back to the scripted demo peer, and says it is a demo and not a model", () => {
    const { source, env, lines } = resolve({ AIVORA_AGENT_COMMAND: "  " })

    expect(source).toBe("demo-peer")
    expect(env.AIVORA_AGENT_COMMAND).toBe(process.execPath)
    expect(JSON.parse(env.AIVORA_AGENT_ARGS)).toEqual([
      expect.stringContaining(normalize(DEMO_AGENT_SCRIPT)),
      "complete",
    ])
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain("demo")
    expect(lines[0]).not.toContain("a real ACP CLI is in use")
  })
})

describe("the PATH lookup", () => {
  function executableDir() {
    const dir = scratch()
    writeFileSync(join(dir, "opencode"), "#!/bin/sh\nexit 0\n")
    chmodSync(join(dir, "opencode"), 0o755)
    return dir
  }

  it("finds an executable by name, and skips a folder with that name", () => {
    const folder = scratch()
    mkdirSync(join(folder, "opencode"))
    const executable = executableDir()
    const env = { PATH: [folder, executable].join(delimiter) }

    expect(findOnPath("opencode", env)).toBe(join(executable, "opencode"))
    expect(findOnPath("codex-acp", env)).toBeUndefined()
  })

  it.skipIf(process.platform === "win32")(
    "skips a file that cannot be run (Windows files have no execute permission)",
    () => {
      const notExecutable = scratch()
      writeFileSync(join(notExecutable, "opencode"), "not a program\n")
      chmodSync(join(notExecutable, "opencode"), 0o644)
      const executable = executableDir()
      const env = { PATH: [notExecutable, executable].join(delimiter) }

      expect(findOnPath("opencode", env)).toBe(join(executable, "opencode"))
    },
  )
})
