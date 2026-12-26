import { spawn } from "node:child_process"
import { once } from "node:events"
import type { ModelSelection } from "@aivora/contracts"
import type { Options } from "@anthropic-ai/claude-agent-sdk"
import { afterEach, describe, expect, it } from "vitest"
import {
  type ClaudeQuery,
  type ClaudeQueryFn,
  createClaudeAdapter,
} from "../src/providers/claude/claude-adapter.ts"
import { createWindowsClaudeProcess } from "../src/providers/claude/claude-process.ts"

const SELECTION: ModelSelection = { provider: "claude", model: "claude-opus-4-7", options: [] }
const COMMAND = "setTimeout(() => {}, 60000)"
const CLI = `
  const command = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(COMMAND)}], { stdio: "ignore", detached: true, windowsHide: true })
  console.log(command.pid)
  process.stdin.resume()
  process.stdin.on("end", () => process.exit(0))
`

const started: number[] = []

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

afterEach(() => {
  for (const pid of started.splice(0)) if (alive(pid)) process.kill(pid)
})

function cliWithCommand() {
  let commandPid: (pid: number) => void = () => undefined
  const command = new Promise<number>((resolve) => {
    commandPid = resolve
  })
  const queryFn: ClaudeQueryFn = ({ options }) => {
    const launch: NonNullable<Options["spawnClaudeCodeProcess"]> =
      options.spawnClaudeCodeProcess ??
      ((input) => spawn(input.command, input.args, { stdio: ["pipe", "pipe", "pipe"] }))
    const cli = launch({
      command: process.execPath,
      args: ["-e", CLI],
      env: process.env,
      signal: new AbortController().signal,
    })
    const exited = once(cli as never, "exit")
    async function* run() {
      const [chunk] = await once(cli.stdout, "data")
      const pid = Number(String(chunk))
      started.push(pid)
      yield {
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [{ task_id: "b1", task_type: "local_bash", description: "dev" }],
      }
      commandPid(pid)
      await exited
    }
    return Object.assign(run(), {
      interrupt: async () => undefined,
      setPermissionMode: async () => undefined,
      initializationResult: async () => ({}),
      close: () => {
        cli.stdin.end()
      },
    }) as unknown as ClaudeQuery
  }
  return { command, queryFn }
}

describe.runIf(process.platform === "win32")("claude process tree on Windows", () => {
  it("ends the background command before the close is reported", async () => {
    const { command, queryFn } = cliWithCommand()
    const adapter = createClaudeAdapter({ query: queryFn, env: {} })
    await adapter.start({
      threadId: "t1",
      cwd: process.cwd(),
      selection: SELECTION,
      text: "x",
      deferTurn: true,
    })
    const pid = await command
    expect(alive(pid)).toBe(true)
    expect(adapter.hasBackgroundWork?.("t1")).toBe(true)
    await adapter.close("t1")
    expect(alive(pid)).toBe(false)
  })

  it("waits for the CLI to leave before the close is reported", async () => {
    const cli = createWindowsClaudeProcess()
    const child = cli.spawn({
      command: process.execPath,
      args: [
        "-e",
        'process.stdin.resume().on("end", () => setTimeout(() => process.exit(0), 300))',
      ],
      env: process.env,
      signal: new AbortController().signal,
    })
    const pid = (child as unknown as { pid: number }).pid
    started.push(pid)
    child.stdin.end()
    await cli.exited()
    expect(alive(pid)).toBe(false)
  })
})
