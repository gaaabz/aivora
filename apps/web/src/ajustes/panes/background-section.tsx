import type { BackgroundBridge, BackgroundSettings, BackgroundState } from "@aivora/contracts"
import { type JSX, useEffect, useMemo, useState } from "react"

import { SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "./settings-section"

export function readBackgroundBridge(candidate: unknown): BackgroundBridge | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined
  return typeof (candidate as Partial<BackgroundBridge>).backgroundSettings === "function"
    ? (candidate as BackgroundBridge)
    : undefined
}

export function BackgroundRows({
  state,
  failed,
  onChange,
}: {
  readonly state: BackgroundState
  readonly failed: boolean
  readonly onChange: (change: Partial<BackgroundSettings>) => void
}): JSX.Element {
  return (
    <SettingsSection title="Segundo plano">
      <SettingsCard>
        {state.trayAvailable ? (
          <SettingsRow
            title="Seguir en la bandeja al cerrar"
            desc="Al cerrar la ventana, Aivora sigue en marcha en la bandeja del sistema y los agentes continúan. Ábrela o sal desde su ícono."
            first
          >
            <SettingsSwitch
              label="Seguir en la bandeja al cerrar"
              checked={state.keepInTray}
              onCheckedChange={(keepInTray) => onChange({ keepInTray })}
            />
          </SettingsRow>
        ) : null}
        <SettingsRow
          title="Evitar que la PC se suspenda"
          desc="Mantiene la PC despierta mientras Aivora está en marcha. La pantalla sí puede apagarse, y cerrar la tapa de una laptop la suspende igual."
          first={!state.trayAvailable}
        >
          <SettingsSwitch
            label="Evitar que la PC se suspenda"
            checked={state.preventSleep}
            onCheckedChange={(preventSleep) => onChange({ preventSleep })}
          />
        </SettingsRow>
      </SettingsCard>
      {failed ? (
        <p role="alert" className="m-0 text-sm text-[#FCA5A5]">
          No se pudo guardar el ajuste. Inténtalo de nuevo.
        </p>
      ) : null}
    </SettingsSection>
  )
}

export function BackgroundSection(): JSX.Element | null {
  const bridge = useMemo(
    () => readBackgroundBridge(typeof window === "undefined" ? undefined : window.aivora),
    [],
  )
  const [state, setState] = useState<BackgroundState | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    void bridge?.backgroundSettings().then(setState, () => undefined)
  }, [bridge])

  if (bridge === undefined || state === null) return null
  return (
    <BackgroundRows
      state={state}
      failed={failed}
      onChange={(change) => {
        void bridge.changeBackgroundSettings(change).then(
          (after) => {
            setState(after)
            setFailed(false)
          },
          () => setFailed(true),
        )
      }}
    />
  )
}
