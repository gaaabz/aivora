import type { JSX } from "react"
import { useEffect, useState } from "react"

import {
  type Microphone,
  microphonesIn,
  SYSTEM_MICROPHONE,
  savedMicrophone,
  saveMicrophone,
} from "@/chat/dictation/microphone"
import { Button } from "@/components/ui/button"
import { useVideoStatus } from "@/media/video-status"
import { isRemote } from "@/remote/only-on-computer"

import type { SettingsPaneId } from "../settings-nav"
import { installText } from "./apps-pane"
import { SettingsCard, SettingsRow, SettingsSection, SettingsSelect } from "./settings-section"

export interface MicrophoneRowProps {
  readonly microphones: readonly Microphone[] | undefined
  readonly value: string
  readonly onChange: (id: string) => void
}

export function MicrophoneRow({ microphones, value, onChange }: MicrophoneRowProps): JSX.Element {
  const missing =
    value !== SYSTEM_MICROPHONE && microphones?.some(({ id }) => id === value) === false
  return (
    <SettingsRow
      first
      title="Micrófono"
      desc={
        microphones?.length === 0
          ? "No hay ningún micrófono conectado."
          : missing
            ? "El micrófono que elegiste no está conectado. Se usará el del sistema."
            : "El que Aivora usa cuando dictas en el chat."
      }
    >
      {microphones === undefined || microphones.length === 0 ? null : (
        <SettingsSelect
          label="Micrófono"
          value={missing ? SYSTEM_MICROPHONE : value}
          options={[
            { value: SYSTEM_MICROPHONE, label: "El del sistema" },
            ...microphones.map(({ id, label }) => ({ value: id, label })),
          ]}
          onChange={onChange}
        />
      )}
    </SettingsRow>
  )
}

export function VoicePane({
  onPaneChange,
}: {
  readonly onPaneChange: (pane: SettingsPaneId) => void
}): JSX.Element {
  const [microphones, setMicrophones] = useState<readonly Microphone[]>()
  const [value, setValue] = useState(() => savedMicrophone())
  const { status, error } = useVideoStatus()

  useEffect(() => {
    const devices = navigator.mediaDevices
    let current = true
    const read = (): void => {
      void devices.enumerateDevices().then(
        (found) => {
          if (current) setMicrophones(microphonesIn(found))
        },
        () => {
          if (current) setMicrophones([])
        },
      )
    }
    read()
    devices.addEventListener("devicechange", read)
    return () => {
      current = false
      devices.removeEventListener("devicechange", read)
    }
  }, [])

  return (
    <SettingsSection title="Dictado">
      <span className="text-(--ink-250)">
        Pulsa el micrófono del chat y habla, hasta dos minutos. El texto queda en el mensaje para
        que lo revises: nunca se envía solo.{" "}
        {isRemote()
          ? "El audio va a la PC donde corre Aivora y se borra al terminar."
          : "El audio no sale de este equipo y se borra al terminar."}
      </span>
      <SettingsCard>
        <MicrophoneRow
          microphones={microphones}
          value={value}
          onChange={(id) => {
            saveMicrophone(id)
            setValue(id)
          }}
        />
        <SettingsRow
          first={false}
          title="Motor de voz"
          desc="Whisper, el mismo que escribe los subtítulos."
        >
          <span className="flex-none text-xs text-[#A1A1AA]">
            {status === undefined
              ? (error ?? "Consultando…")
              : status.speech.supported
                ? installText(status.speech)
                : "No disponible en este equipo"}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => onPaneChange("video")}>
            Ver
          </Button>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  )
}
