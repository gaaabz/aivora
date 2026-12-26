import type {
  ProviderSetup,
  ProviderSetupBridge,
  ProviderSetupCommand,
  ProviderSetupOutcome,
} from "@aivora/contracts"
import { useCallback, useEffect, useRef, useState } from "react"

const POLL_MS = 1000

export const NO_SETUP_BRIDGE_MESSAGE = "Esta ventana no puede instalar proveedores."

export function readProviderSetupBridge(candidate: unknown): ProviderSetupBridge | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined
  return typeof (candidate as Partial<ProviderSetupBridge>).providerSetup === "function"
    ? (candidate as ProviderSetupBridge)
    : undefined
}

export async function askProviderSetup(
  bridge: ProviderSetupBridge | undefined,
  command?: ProviderSetupCommand,
): Promise<ProviderSetupOutcome> {
  if (bridge === undefined) return { ok: false, message: NO_SETUP_BRIDGE_MESSAGE }
  try {
    return await (command === undefined
      ? bridge.providerSetup()
      : bridge.changeProviderSetup(command))
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

export function finishedDrivers(
  before: readonly ProviderSetup[],
  after: readonly ProviderSetup[],
): readonly string[] {
  return after
    .filter(({ driver, state, version, task }) => {
      const last = before.find((setup) => setup.driver === driver)
      return (
        last !== undefined &&
        ((last.task !== undefined && task === undefined) ||
          last.state !== state ||
          last.version !== version)
      )
    })
    .map(({ driver }) => driver)
}

export interface ProviderSetupState {
  readonly setups: readonly ProviderSetup[]
  readonly error: string | undefined
  readonly change: (command: ProviderSetupCommand) => void
}

export function useProviderSetup(onFinished: () => void): ProviderSetupState {
  const [setups, setSetups] = useState<readonly ProviderSetup[]>([])
  const [error, setError] = useState<string>()
  const last = useRef<readonly ProviderSetup[]>([])
  const finished = useRef(onFinished)
  finished.current = onFinished

  const ask = useCallback(async (command?: ProviderSetupCommand): Promise<void> => {
    const outcome = await askProviderSetup(
      readProviderSetupBridge((globalThis as { aivora?: unknown }).aivora),
      command,
    )
    setError(outcome.ok ? undefined : outcome.message)
    if (!outcome.ok) return
    const done = finishedDrivers(last.current, outcome.providers).length > 0
    last.current = outcome.providers
    setSetups(outcome.providers)
    if (done) finished.current()
  }, [])

  useEffect(() => {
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
  }, [ask])

  return { setups, error, change: (command) => void ask(command) }
}
