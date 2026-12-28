import type { AppUpdateAction, AppUpdateState } from "@aivora/contracts"
import { useEffect, useMemo, useState } from "react"

import { nextUpdateAction, readUpdateBridge } from "./update-model"

export interface AppUpdateControl {
  readonly state: AppUpdateState | null
  readonly action: AppUpdateAction | null
  readonly confirming: boolean
  readonly press: () => void
  readonly confirm: () => void
  readonly cancel: () => void
}

export function useAppUpdate(): AppUpdateControl {
  const bridge = useMemo(
    () => readUpdateBridge(typeof window === "undefined" ? undefined : window.aivora),
    [],
  )
  const [state, setState] = useState<AppUpdateState | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    if (bridge === undefined) return
    let pushed = false
    const stop = bridge.onAppUpdate((next) => {
      pushed = true
      setState(next)
    })
    void bridge.appUpdate().then(
      (current) => {
        if (!pushed) setState(current)
      },
      () => undefined,
    )
    return stop
  }, [bridge])

  const action = state === null || busy ? null : nextUpdateAction(state)

  function run(next: AppUpdateAction): void {
    if (bridge === undefined) return
    setBusy(true)
    void bridge.changeAppUpdate(next).then(
      (after) => {
        setState(after)
        setBusy(next === "install" && after.status === "downloaded")
      },
      () => setBusy(false),
    )
  }

  return {
    state,
    action,
    confirming,
    press: () => {
      if (action === "install") setConfirming(true)
      else if (action !== null) run(action)
    },
    confirm: () => {
      setConfirming(false)
      if (action === "install") run("install")
    },
    cancel: () => setConfirming(false),
  }
}
