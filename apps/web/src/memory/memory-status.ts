import type { MemoryAction, MemoryBridge, MemoryOutcome, MemoryStatus } from "@aivora/contracts"
import { useCallback, useEffect, useState } from "react"

const POLL_MS = 1000

export const NO_MEMORY_BRIDGE_MESSAGE = "Esta ventana no puede consultar la memoria."

export function readMemoryBridge(candidate: unknown): MemoryBridge | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined
  return typeof (candidate as Partial<MemoryBridge>).memoryStatus === "function"
    ? (candidate as MemoryBridge)
    : undefined
}

export async function askMemory(
  bridge: MemoryBridge | undefined,
  action?: MemoryAction,
): Promise<MemoryOutcome> {
  if (bridge === undefined) return { ok: false, message: NO_MEMORY_BRIDGE_MESSAGE }
  try {
    return await (action === undefined ? bridge.memoryStatus() : bridge.changeMemory(action))
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

export async function chooseObsidianFolder(
  bridge: MemoryBridge | undefined,
  folder: string | null,
): Promise<MemoryOutcome> {
  if (bridge === undefined) return { ok: false, message: NO_MEMORY_BRIDGE_MESSAGE }
  try {
    return await bridge.setObsidianFolder(folder)
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

export interface MemoryStatusState {
  readonly status: MemoryStatus | undefined
  readonly error: string | undefined
  readonly change: (action?: MemoryAction) => Promise<void>
  readonly setFolder: (folder: string | null) => Promise<string | undefined>
}

export function useMemoryStatus(watching: (status: MemoryStatus) => boolean): MemoryStatusState {
  const [status, setStatus] = useState<MemoryStatus>()
  const [error, setError] = useState<string>()
  const following = status === undefined || watching(status)

  const ask = useCallback(async (action?: MemoryAction): Promise<void> => {
    const outcome = await askMemory(
      readMemoryBridge((globalThis as { aivora?: unknown }).aivora),
      action,
    )
    setError(outcome.ok ? undefined : outcome.message)
    if (outcome.ok) setStatus(outcome.status)
  }, [])

  const setFolder = useCallback(async (folder: string | null) => {
    const outcome = await chooseObsidianFolder(
      readMemoryBridge((globalThis as { aivora?: unknown }).aivora),
      folder,
    )
    if (!outcome.ok) return outcome.message
    setStatus(outcome.status)
    return undefined
  }, [])

  useEffect(() => {
    if (!following) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let current = true
    const poll = async (): Promise<void> => {
      await ask()
      if (current) timer = setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [ask, following])

  return { status, error, change: ask, setFolder }
}
