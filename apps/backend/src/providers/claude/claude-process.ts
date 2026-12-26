import { type ChildProcess, execFile, spawn } from "node:child_process"
import type { Options } from "@anthropic-ai/claude-agent-sdk"

export const TREE_EXIT_MS = 5_000
const POLL_MS = 50
const STDERR_TAIL_LENGTH = 2_048

export interface ClaudeProcess {
  readonly spawn: NonNullable<Options["spawnClaudeCodeProcess"]>
  stop(): Promise<void>
  exited(): Promise<void>
  stderr(): string
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

function killWindowsTree(root: number): Promise<number[]> {
  return new Promise((resolve, reject) => {
    execFile(
      "taskkill",
      ["/pid", String(root), "/T", "/F"],
      { windowsHide: true },
      (error, stdout, stderr) => {
        if (error !== null && typeof error.code !== "number") {
          reject(error)
          return
        }
        const named = [...`${stdout}${stderr}`.matchAll(/PID\s+(\d+)/g)].map((match) =>
          Number(match[1]),
        )
        resolve([...new Set([root, ...named])].filter((pid) => pid !== process.pid))
      },
    )
  })
}

export function createWindowsClaudeProcess(): ClaudeProcess {
  let child: ChildProcess | undefined
  let stopping: Promise<void> | undefined
  let tail = ""

  function running(): boolean {
    return child?.pid !== undefined && child.exitCode === null && child.signalCode === null
  }

  async function stopTree(): Promise<void> {
    if (child?.pid === undefined || !running()) return
    const pids = await killWindowsTree(child.pid)
    const deadline = Date.now() + TREE_EXIT_MS
    while (pids.some(alive)) {
      if (Date.now() > deadline) {
        throw new Error("Claude Code or one of its commands is still running")
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    }
  }

  function stop(): Promise<void> {
    stopping ??= stopTree()
    return stopping
  }

  return {
    spawn({ command, args, cwd, env, signal }) {
      const spawned = spawn(command, args, {
        cwd,
        env,
        signal,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      })
      child = spawned
      spawned.stderr.setEncoding("utf8")
      spawned.stderr.on("data", (chunk: string) => {
        tail = `${tail}${chunk}`.slice(-STDERR_TAIL_LENGTH)
      })
      return spawned
    },
    stop,
    async exited() {
      const deadline = Date.now() + TREE_EXIT_MS
      while (running() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      }
      await stop()
    },
    stderr: () => tail.trim(),
  }
}
