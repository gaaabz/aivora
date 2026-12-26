import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { startAgentSessionFromCommand } from "../src/agent-adapter.ts"
import { createAuditLog } from "../src/audit-log.ts"
import { type ClaudeQueryFn, createClaudeAdapter } from "../src/providers/claude/claude-adapter.ts"
import { probeClaudeAuth } from "../src/providers/claude/claude-probe.ts"
import { createCodexAdapter } from "../src/providers/codex/codex-adapter.ts"
import { probeCodexAuth } from "../src/providers/codex/codex-probe.ts"
import { mergeInstanceEnvironment } from "../src/providers/instance-environment.ts"
import { probeVersion } from "../src/providers/probe-cli.ts"

const PRIVATE = ["AIVORA_BACKEND_TOKEN", "AIVORA_ALLOWED_ORIGINS"]
const SELECTION = { provider: "claude", model: "claude-opus-5-5", options: [] } as const
const root = mkdtempSync(join(tmpdir(), "aivora-provider-env-"))
const dump = join(root, "env.json")
const script = join(root, "dump.mjs")
const binary = join(root, process.platform === "win32" ? "codex.cmd" : "codex")

writeFileSync(
  script,
  `import { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env))\nconsole.log("codex-cli 0.156.0")\n`,
)
writeFileSync(
  binary,
  process.platform === "win32"
    ? `@"${process.execPath}" "${script}" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
)
chmodSync(binary, 0o755)

function received(): Record<string, string> {
  expect(existsSync(dump)).toBe(true)
  return JSON.parse(readFileSync(dump, "utf8")) as Record<string, string>
}

function expectClean(env: Record<string, string | undefined> | undefined): void {
  expect(env?.AIVORA_ENV_MARKER).toBe("kept")
  for (const name of PRIVATE) expect(Object.keys(env ?? {})).not.toContain(name)
}

beforeEach(() => {
  rmSync(dump, { force: true })
  for (const name of PRIVATE) vi.stubEnv(name, "launch-secret")
  vi.stubEnv("AIVORA_ENV_MARKER", "kept")
  vi.stubEnv("AIVORA_CODEX_PATH", binary)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

describe("the environment handed to provider processes", () => {
  it("keeps the launch credentials out of a Claude session and its probe", async () => {
    const seen: (Record<string, string | undefined> | undefined)[] = []
    const query: ClaudeQueryFn = (params) => {
      seen.push(params.options.env)
      return {
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise<never>(() => undefined),
        }),
        interrupt: async () => undefined,
        close: () => undefined,
        setPermissionMode: async () => undefined,
        initializationResult: async () => ({}) as never,
      }
    }
    await createClaudeAdapter({ query }).start({
      threadId: "main",
      cwd: root,
      selection: SELECTION,
      text: "hola",
    })
    await probeClaudeAuth({ query })
    expect(seen).toHaveLength(3)
    for (const env of seen) expectClean(env)
  })

  it("keeps them out of a Codex session", async () => {
    const adapter = createCodexAdapter()
    await adapter
      .start({
        threadId: "main",
        cwd: root,
        selection: { provider: "codex", model: "gpt", options: [] },
        text: "hola",
      })
      .catch(() => undefined)
    await adapter.dispose()
    expectClean(received())
  })

  it("keeps them out of the Codex probe", async () => {
    await probeCodexAuth().catch(() => undefined)
    expectClean(received())
  })

  it("keeps them out of a version probe", async () => {
    expect(await probeVersion(binary)).toEqual({ kind: "ok", version: "0.156.0" })
    expectClean(received())
  })

  it("keeps them out of a configured agent command", async () => {
    await startAgentSessionFromCommand({
      command: { command: process.execPath, args: [script] },
      audit: createAuditLog(),
      agentId: "aivora.test",
      adapter: "test",
      grants: [],
      budget: { maxCostUsd: 1, maxTokens: 1 },
      cwd: root,
    }).catch(() => undefined)
    expectClean(received())
  })

  it("matches the names without regard to case, as Windows does", () => {
    const env = mergeInstanceEnvironment({ aivora_backend_token: "x", KEEP: "1" }, [], undefined)
    expect(env).toEqual({ KEEP: "1" })
  })

  it("does not pass on the Claude session that launched Aivora", () => {
    const host = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "x", CLAUDE_CODE_MESSAGING_TOKEN: "x" }
    const own = { CLAUDE_CONFIG_DIR: "C:/claude", CLAUDE_CODE_GIT_BASH_PATH: "bash.exe" }
    expect(mergeInstanceEnvironment({ ...host, ...own }, [], undefined)).toEqual(own)
  })
})
