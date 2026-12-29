import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { MicrophoneRow } from "../src/ajustes/panes/voice-pane"
import { clock, DictationButton } from "../src/chat/dictation/dictation-button"
import { microphoneError, microphonesIn } from "../src/chat/dictation/microphone"
import { appended, samplesOf } from "../src/chat/dictation/transcribe"
import type { DictationPhase } from "../src/chat/dictation/use-dictation"

const noop = (): void => undefined

function button(phase: DictationPhase): string {
  return renderToStaticMarkup(
    createElement(DictationButton, {
      controls: {
        phase,
        seconds: 65,
        error: undefined,
        missing: false,
        dismiss: noop,
        start: noop,
        finish: noop,
        discard: noop,
      },
      disabled: false,
    }),
  )
}

function device(kind: MediaDeviceKind, deviceId: string, label: string): MediaDeviceInfo {
  return { kind, deviceId, label, groupId: "", toJSON: () => ({}) }
}

describe("dictation", () => {
  it("adds the text after what is already written", () => {
    expect(appended("", "hola")).toBe("hola")
    expect(appended("Buenas", "hola")).toBe("Buenas hola")
    expect(appended("Buenas\n", "hola")).toBe("Buenas\nhola")
  })

  it("mixes the channels and never passes the range", () => {
    const samples = samplesOf([new Float32Array([1, 2, -2]), new Float32Array([0, 2, -2])])
    expect([...samples]).toEqual([16_384, 32_767, -32_767])
    expect(samplesOf([])).toHaveLength(0)
  })

  it("lists each microphone once", () => {
    const found = microphonesIn([
      device("audioinput", "default", "Predeterminado"),
      device("audioinput", "communications", "Comunicaciones"),
      device("audioinput", "a", "USB"),
      device("audioinput", "b", ""),
      device("videoinput", "c", "Cámara"),
    ])
    expect(found).toEqual([
      { id: "a", label: "USB" },
      { id: "b", label: "Micrófono 2" },
    ])
  })

  it("explains why the microphone does not open", () => {
    expect(microphoneError(new DOMException("", "NotFoundError"))).toContain("ningún micrófono")
    const denied = new DOMException("", "NotAllowedError")
    expect(microphoneError(denied, "Win32")).toContain("Configuración de Windows")
    expect(microphoneError(denied, "MacIntel")).toContain("Ajustes del Sistema")
  })

  it("says when there is no microphone or the chosen one is gone", () => {
    const row = (microphones: readonly { id: string; label: string }[]): string =>
      renderToStaticMarkup(
        createElement(MicrophoneRow, { microphones, value: "gone", onChange: noop }),
      )
    expect(row([])).toContain("No hay ningún micrófono conectado")
    expect(row([{ id: "a", label: "USB" }])).toContain("no está conectado")
  })

  it("can finish or discard while recording and only discard while it writes", () => {
    expect(clock(65)).toBe("1:05")
    expect(button("idle")).toContain('aria-label="Dictar"')
    expect(button("recording")).toContain('aria-label="Terminar el dictado"')
    expect(button("transcribing")).toContain('aria-label="Descartar el dictado"')
    expect(button("transcribing")).not.toContain('aria-label="Terminar el dictado"')
  })
})
