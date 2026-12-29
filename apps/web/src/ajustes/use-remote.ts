import type {
  RemoteBridge,
  RemoteCode,
  RemoteCommand,
  RemoteOutcome,
  RemoteStatus,
} from "@aivora/contracts"
import { useCallback, useEffect, useRef, useState } from "react"

const POLL_MS = 3000

export function readRemoteBridge(candidate: unknown): RemoteBridge | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined
  return typeof (candidate as Partial<RemoteBridge>).remoteStatus === "function"
    ? (candidate as RemoteBridge)
    : undefined
}

export async function askRemote(
  bridge: RemoteBridge | undefined,
  command?: RemoteCommand,
): Promise<RemoteOutcome> {
  if (bridge === undefined) {
    return { ok: false, message: "Esta ventana no puede consultar el acceso remoto." }
  }
  try {
    return await (command === undefined ? bridge.remoteStatus() : bridge.changeRemote(command))
  } catch {
    return { ok: false, message: "No se pudo consultar el acceso remoto." }
  }
}

export function shownCode(
  status: RemoteStatus | undefined,
  code: RemoteCode | undefined,
): RemoteCode | undefined {
  return code !== undefined && status?.codeExpiresAt === code.expiresAt ? code : undefined
}

export interface RemoteState {
  readonly status: RemoteStatus | undefined
  readonly code: RemoteCode | undefined
  readonly error: string | undefined
  readonly busy: boolean
  readonly change: (command: RemoteCommand) => Promise<string | undefined>
}

export function useRemote(): RemoteState {
  const [status, setStatus] = useState<RemoteStatus>()
  const [code, setCode] = useState<RemoteCode>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const changes = useRef(0)

  const change = useCallback(async (command: RemoteCommand): Promise<string | undefined> => {
    changes.current += 1
    const turn = changes.current
    setBusy(true)
    const outcome = await askRemote(
      readRemoteBridge((globalThis as { aivora?: unknown }).aivora),
      command,
    )
    if (turn === changes.current) setBusy(false)
    if (!outcome.ok) return outcome.message
    if (turn === changes.current) setStatus(outcome.status)
    if (outcome.code !== undefined) setCode(outcome.code)
    return undefined
  }, [])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let current = true
    const poll = async (): Promise<void> => {
      const turn = changes.current
      const outcome = await askRemote(readRemoteBridge((globalThis as { aivora?: unknown }).aivora))
      if (!current) return
      if (turn === changes.current) {
        setError(outcome.ok ? undefined : outcome.message)
        if (outcome.ok) setStatus(outcome.status)
      }
      timer = setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [])

  return { status, code: shownCode(status, code), error, busy, change }
}
