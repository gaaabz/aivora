import {
  type MemoryBridge,
  type MemoryStatus,
  SUITE_PARTS,
  suitePart,
  type VideoBridge,
  type VideoStatus,
} from "@aivora/contracts"

import { askMemory } from "@/memory/memory-status"

import { INSTALL_ACTIONS, installingPart } from "./installation"
import { askVideo } from "./video-status"

const POLL_MS = 1000
const STOPPED = "La instalación se detuvo antes de terminar."

export const PREPARE_PARTS = ["memory", "video", "speech"] as const

export type PreparePart = (typeof PREPARE_PARTS)[number]

export type PrepareFailures = Readonly<Partial<Record<PreparePart, string>>>

export interface PlannedPart {
  readonly part: PreparePart
  readonly bytes: number
}

export interface PrepareProgress {
  readonly part: PreparePart
  readonly percent: number
}

export interface PrepareBridges {
  readonly memory: MemoryBridge | undefined
  readonly video: VideoBridge | undefined
}

export interface PrepareRun extends PrepareBridges {
  readonly signal: AbortSignal
  readonly report: (progress: PrepareProgress) => void
  readonly wait?: () => Promise<void>
}

type Follow = (percent: number) => void

const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, POLL_MS))

function lacksMemory({ state }: MemoryStatus): boolean {
  return state === "absent" || state === "declined"
}

export async function needsPreparation({
  memory,
  video,
}: PrepareBridges): Promise<boolean | undefined> {
  const remembered = await askMemory(memory)
  if (!remembered.ok) return undefined
  if (remembered.status.state !== "absent") return false
  if (remembered.status.checking) return undefined
  const suite = await askVideo(video)
  if (!suite.ok) return undefined
  return SUITE_PARTS.every((part) => suitePart(suite.status, part).install.state !== "installed")
}

export function isReady(part: PreparePart, memory: MemoryStatus, video: VideoStatus): boolean {
  return part === "memory"
    ? memory.version !== undefined
    : suitePart(video, part).install.state === "installed"
}

export function isAvailable(part: PreparePart, video: VideoStatus): boolean {
  return part === "memory" || suitePart(video, part).supported
}

export function planParts(
  selected: ReadonlySet<PreparePart>,
  memory: MemoryStatus,
  video: VideoStatus,
): readonly PlannedPart[] {
  const listed = new Set<string>()
  return PREPARE_PARTS.filter(
    (part) => selected.has(part) && isAvailable(part, video) && !isReady(part, memory, video),
  ).map((part) => {
    if (part === "memory") {
      return { part, bytes: memory.engram?.usable === true ? 0 : memory.downloadBytes }
    }
    const fresh = suitePart(video, part).downloads.filter(({ name }) => !listed.has(name))
    for (const { name } of fresh) listed.add(name)
    return { part, bytes: fresh.reduce((sum, { bytes }) => sum + bytes, 0) }
  })
}

async function installMemory(
  { memory, signal, wait = pause }: PrepareRun,
  follow: Follow,
): Promise<string | undefined> {
  let outcome = await askMemory(memory)
  while (!signal.aborted && outcome.ok && lacksMemory(outcome.status) && outcome.status.checking) {
    await wait()
    outcome = await askMemory(memory)
  }
  if (signal.aborted) return undefined
  outcome = await askMemory(memory, "install")
  while (!signal.aborted && outcome.ok && outcome.status.state === "working") {
    if (outcome.status.percent !== undefined) follow(outcome.status.percent)
    await wait()
    outcome = await askMemory(memory)
  }
  if (signal.aborted) return undefined
  if (!outcome.ok) return outcome.message
  return lacksMemory(outcome.status) ? (outcome.status.error ?? STOPPED) : undefined
}

async function installSuitePart(
  part: Exclude<PreparePart, "memory">,
  { video, signal, wait = pause }: PrepareRun,
  follow: Follow,
): Promise<string | undefined> {
  let outcome = await askVideo(video)
  while (!signal.aborted && outcome.ok) {
    const active = installingPart(outcome.status)
    if (active === undefined || active.part === part) break
    await wait()
    outcome = await askVideo(video)
  }
  if (signal.aborted) return undefined
  outcome = await askVideo(video, INSTALL_ACTIONS[part])
  while (!signal.aborted && outcome.ok) {
    const { install } = suitePart(outcome.status, part)
    if (install.state !== "installing") break
    follow(install.percent)
    await wait()
    outcome = await askVideo(video)
  }
  if (signal.aborted) {
    await askVideo(video, "cancel")
    return undefined
  }
  if (!outcome.ok) return outcome.message
  const { install } = suitePart(outcome.status, part)
  if (install.state === "installed") return undefined
  return install.state === "failed" ? install.message : STOPPED
}

export async function installParts(
  plan: readonly PlannedPart[],
  run: PrepareRun,
): Promise<PrepareFailures> {
  const total = Math.max(
    1,
    plan.reduce((sum, { bytes }) => sum + bytes, 0),
  )
  const failures: Partial<Record<PreparePart, string>> = {}
  let before = 0
  for (const { part, bytes } of plan) {
    if (run.signal.aborted) break
    const follow: Follow = (percent) =>
      run.report({ part, percent: Math.floor(((before + (bytes * percent) / 100) / total) * 100) })
    follow(0)
    const failure = await (part === "memory"
      ? installMemory(run, follow)
      : installSuitePart(part, run, follow))
    if (failure !== undefined) failures[part] = failure
    before += bytes
  }
  return failures
}
