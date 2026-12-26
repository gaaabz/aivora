import { type ChildProcess, spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import {
  AGENT_ARGS_ENV,
  AGENT_COMMAND_ENV,
  ALLOWED_ORIGINS_ENV,
  BACKEND_TOKEN_ENV,
  readBackendEnv,
} from "../src/env.ts"

/**
 * R3-envcov-1: the environment contract is the backend's boot gate, so every way it can
 * refuse is pinned here — both in the module and, more importantly, at the boundary main
 * actually sees: the `failed` IPC message and exit code 1.
 *
 * The bearer is a secret: no rejection message, no stderr line and no IPC payload may
 * contain it, which is asserted with a token that is present in the environment.
 */

const BACKEND_ENTRY = fileURLToPath(new URL("../src/index.ts", import.meta.url))
const TOKEN = "env-contract-token-6a1f9c3e"
const VALID_ORIGINS = '["http://127.0.0.1:5173"]'

const children: ChildProcess[] = []

interface RejectionCase {
  readonly name: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly message: string
}

/** The two variables every case also carries, so one refusal is the only thing under test. */
const VALID = { [BACKEND_TOKEN_ENV]: TOKEN, [ALLOWED_ORIGINS_ENV]: VALID_ORIGINS }

const cases: RejectionCase[] = [
  {
    name: "a missing token",
    env: { [ALLOWED_ORIGINS_ENV]: VALID_ORIGINS },
    message: `${BACKEND_TOKEN_ENV} is required`,
  },
  {
    name: "an empty token",
    env: { [BACKEND_TOKEN_ENV]: "", [ALLOWED_ORIGINS_ENV]: VALID_ORIGINS },
    message: `${BACKEND_TOKEN_ENV} is required`,
  },
  {
    name: "missing origins",
    env: { [BACKEND_TOKEN_ENV]: TOKEN },
    message: `${ALLOWED_ORIGINS_ENV} is required`,
  },
  {
    name: "empty origins",
    env: { [BACKEND_TOKEN_ENV]: TOKEN, [ALLOWED_ORIGINS_ENV]: "" },
    message: `${ALLOWED_ORIGINS_ENV} is required`,
  },
  {
    name: "origins that are not JSON",
    env: { [BACKEND_TOKEN_ENV]: TOKEN, [ALLOWED_ORIGINS_ENV]: "http://127.0.0.1:5173" },
    message: `${ALLOWED_ORIGINS_ENV} is not valid JSON`,
  },
  {
    name: "an empty origins array",
    env: { [BACKEND_TOKEN_ENV]: TOKEN, [ALLOWED_ORIGINS_ENV]: "[]" },
    message: `${ALLOWED_ORIGINS_ENV} must be a non-empty JSON array of origins`,
  },
  {
    name: "a JSON object instead of an array",
    env: { [BACKEND_TOKEN_ENV]: TOKEN, [ALLOWED_ORIGINS_ENV]: '{"origin":"http://x"}' },
    message: `${ALLOWED_ORIGINS_ENV} must be a non-empty JSON array of origins`,
  },
  {
    name: "a non-string origin entry",
    env: {
      [BACKEND_TOKEN_ENV]: TOKEN,
      [ALLOWED_ORIGINS_ENV]: `[${VALID_ORIGINS.slice(1, -1)}, 42]`,
    },
    message: `${ALLOWED_ORIGINS_ENV} entries must be non-empty strings`,
  },
  {
    name: "an empty-string origin entry",
    env: { [BACKEND_TOKEN_ENV]: TOKEN, [ALLOWED_ORIGINS_ENV]: '[""]' },
    message: `${ALLOWED_ORIGINS_ENV} entries must be non-empty strings`,
  },
  {
    name: "an entry that is not an origin",
    env: { [BACKEND_TOKEN_ENV]: TOKEN, [ALLOWED_ORIGINS_ENV]: '["not-an-origin"]' },
    message: `${ALLOWED_ORIGINS_ENV} entry is not an origin: not-an-origin`,
  },
  {
    name: "an entry that is not a bare origin",
    env: { [BACKEND_TOKEN_ENV]: TOKEN, [ALLOWED_ORIGINS_ENV]: '["http://127.0.0.1:5173/"]' },
    message: `${ALLOWED_ORIGINS_ENV} entry is not a bare origin: http://127.0.0.1:5173/`,
  },
  {
    name: "an empty agent command",
    env: { ...VALID, [AGENT_COMMAND_ENV]: "   " },
    message: `${AGENT_COMMAND_ENV} must name a command`,
  },
  {
    name: "agent arguments with no agent command",
    env: { ...VALID, [AGENT_ARGS_ENV]: '["--acp"]' },
    message: `${AGENT_ARGS_ENV} requires ${AGENT_COMMAND_ENV}`,
  },
  {
    name: "agent arguments that are not JSON",
    env: { ...VALID, [AGENT_COMMAND_ENV]: "/opt/acp/agent", [AGENT_ARGS_ENV]: "--acp" },
    message: `${AGENT_ARGS_ENV} is not valid JSON`,
  },
  {
    name: "agent arguments that are not an array",
    env: { ...VALID, [AGENT_COMMAND_ENV]: "/opt/acp/agent", [AGENT_ARGS_ENV]: '"--acp"' },
    message: `${AGENT_ARGS_ENV} must be a JSON array of arguments`,
  },
  {
    name: "a non-string agent argument",
    env: { ...VALID, [AGENT_COMMAND_ENV]: "/opt/acp/agent", [AGENT_ARGS_ENV]: '["--acp", 42]' },
    message: `${AGENT_ARGS_ENV} entries must be non-empty strings`,
  },
  {
    name: "an empty-string agent argument",
    env: { ...VALID, [AGENT_COMMAND_ENV]: "/opt/acp/agent", [AGENT_ARGS_ENV]: '["--acp",""]' },
    message: `${AGENT_ARGS_ENV} entries must be non-empty strings`,
  },
]

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  }
})

/** A child environment with the two backend variables under this test's control. */
function envFor(overrides: RejectionCase["env"]): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env[BACKEND_TOKEN_ENV]
  delete env[ALLOWED_ORIGINS_ENV]
  delete env[AGENT_COMMAND_ENV]
  delete env[AGENT_ARGS_ENV]
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  return env
}

describe("the environment contract refuses", () => {
  it.each(cases)("$name", ({ env, message }) => {
    let thrown: unknown
    try {
      readBackendEnv({ ...env })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(Error)
    const observed = thrown instanceof Error ? thrown.message : String(thrown)
    expect(observed).toBe(message)
    expect(observed).not.toContain(TOKEN)
  })

  it("accepts a bare origin list and keeps the token out of the parsed shape", () => {
    const parsed = readBackendEnv({
      [BACKEND_TOKEN_ENV]: TOKEN,
      [ALLOWED_ORIGINS_ENV]: '["http://127.0.0.1:5173","http://localhost:5173"]',
    })

    expect(parsed.allowedOrigins).toEqual(["http://127.0.0.1:5173", "http://localhost:5173"])
    expect(parsed.token).toBe(TOKEN)
  })

  it("carries no agent command when the launch names none", () => {
    const parsed = readBackendEnv({ ...VALID })

    // Unset is not malformed: this launch serves no session, and says so on that route alone.
    expect(parsed.agent).toBeUndefined()
  })

  it("reads the agent command and its arguments as the launch's own configuration", () => {
    const parsed = readBackendEnv({
      ...VALID,
      [AGENT_COMMAND_ENV]: "/opt/acp/agent",
      [AGENT_ARGS_ENV]: '["--acp","--stdio"]',
    })

    expect(parsed.agent).toEqual({ command: "/opt/acp/agent", args: ["--acp", "--stdio"] })
  })

  it("reads a command with no arguments as a command with an empty argument list", () => {
    const parsed = readBackendEnv({ ...VALID, [AGENT_COMMAND_ENV]: " /opt/acp/agent " })

    expect(parsed.agent).toEqual({ command: "/opt/acp/agent", args: [] })
  })
})

describe("the entry point reports the refusal to main", () => {
  it.each(cases)("$name exits 1 after a failed IPC message", async ({ env, message }) => {
    const child = spawn(process.execPath, [BACKEND_ENTRY], {
      env: envFor(env),
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    })
    children.push(child)

    let stdout = ""
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk
    })
    let stderr = ""
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk
    })

    const received = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`main never received the failed IPC message: ${stderr}`)),
        15_000,
      )
      child.once("message", (observed: unknown) => {
        clearTimeout(timer)
        resolve(observed as Record<string, unknown>)
      })
      child.once("exit", (code, signal) => {
        clearTimeout(timer)
        reject(new Error(`exited (code=${String(code)} signal=${String(signal)}) before reporting`))
      })
    })

    expect(received).toEqual({ type: "failed", message })
    expect(String(received.message)).not.toContain(TOKEN)
    expect(stderr).toContain(`aivora-backend: ${message}`)
    expect(stderr).not.toContain(TOKEN)
    expect(stdout).not.toContain("listening on")

    const exitCode = await new Promise<number | null>((resolve) => {
      if (child.exitCode !== null) {
        resolve(child.exitCode)
        return
      }
      child.once("exit", (code) => resolve(code))
    })
    expect(exitCode).toBe(1)
  })
})
