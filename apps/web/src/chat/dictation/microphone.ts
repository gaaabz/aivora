import { currentPlatform, isMacPlatform } from "@/chat/dispatch-mode"
import { browserStorage } from "@/chat/model-picker"

const KEY = "aivora.microphone"
export const SYSTEM_MICROPHONE = "default"

export interface Microphone {
  readonly id: string
  readonly label: string
}

export function savedMicrophone(storage = browserStorage()): string {
  try {
    return storage?.getItem(KEY) ?? SYSTEM_MICROPHONE
  } catch {
    return SYSTEM_MICROPHONE
  }
}

export function saveMicrophone(id: string, storage = browserStorage()): void {
  try {
    storage?.setItem(KEY, id)
  } catch {}
}

export function microphonesIn(devices: readonly MediaDeviceInfo[]): readonly Microphone[] {
  return devices
    .filter(
      ({ kind, deviceId }) =>
        kind === "audioinput" && !["", SYSTEM_MICROPHONE, "communications"].includes(deviceId),
    )
    .map(({ deviceId, label }, index) => ({
      id: deviceId,
      label: label === "" ? `Micrófono ${index + 1}` : label,
    }))
}

export function microphoneError(error: unknown, platform = currentPlatform()): string {
  switch (error instanceof Error || error instanceof DOMException ? error.name : "") {
    case "NotFoundError":
      return "No hay ningún micrófono conectado."
    case "NotAllowedError":
      return isMacPlatform(platform)
        ? "macOS no permite que Aivora use el micrófono. Activa Aivora en Ajustes del Sistema › Privacidad y seguridad › Micrófono y vuelve a abrir la app."
        : "No hay permiso para usar el micrófono. Actívalo en Configuración de Windows › Privacidad y seguridad › Micrófono."
    case "NotReadableError":
      return "Otro programa está usando el micrófono."
    default:
      return "No se pudo usar el micrófono."
  }
}
