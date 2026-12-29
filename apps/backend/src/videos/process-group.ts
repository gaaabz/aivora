import { type ChildProcess, execFile } from "node:child_process"
import { promisify } from "node:util"

export const IN_GROUP = process.platform !== "win32"
const TOP = "/usr/bin/top"
const TOP_ARGS = ["-l", "1", "-stats", "pgrp,mem"]
const TOP_TIMEOUT_MS = 10_000
const TOP_LENGTH = 16 * 1024 * 1024
const MEGABYTES: Readonly<Record<string, number>> = { B: 1 / 1024 ** 2, K: 1 / 1024, M: 1, G: 1024 }

const run = promisify(execFile)

export function killGroup({ pid }: ChildProcess): void {
  if (pid === undefined) return
  try {
    process.kill(-pid, "SIGKILL")
  } catch {}
}

export function megabytesIn(report: string, group: number): number | undefined {
  const used = [...report.matchAll(/^\s*(\d+)\s+([\d.]+)([BKMG])[+-]?\s*$/gm)]
    .filter(([, owner]) => Number(owner) === group)
    .map(([, , amount, unit = ""]) => Number(amount) * (MEGABYTES[unit] ?? 0))
  return used.length === 0 ? undefined : used.reduce((sum, amount) => sum + amount, 0)
}

export async function groupMegabytes(
  group: number,
  signal: AbortSignal,
): Promise<number | undefined> {
  try {
    const options = { signal, timeout: TOP_TIMEOUT_MS, maxBuffer: TOP_LENGTH }
    const { stdout } = await run(TOP, TOP_ARGS, options)
    return megabytesIn(stdout, group)
  } catch {
    return undefined
  }
}
