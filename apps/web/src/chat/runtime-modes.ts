import type { RuntimeMode } from "@aivora/contracts"

export interface RuntimeModeInfo {
  readonly mode: RuntimeMode
  readonly label: string
  readonly description: string
}

export const RUNTIME_MODES: readonly RuntimeModeInfo[] = [
  {
    mode: "approval-required",
    label: "Supervisado",
    description: "Pregunta antes de comandos y cambios de archivos.",
  },
  {
    mode: "auto-accept-edits",
    label: "Aceptar ediciones",
    description: "Aprueba las ediciones solo y pregunta antes de otras acciones.",
  },
  {
    mode: "auto",
    label: "Automático",
    description:
      "Los proveedores compatibles aprueban las acciones rutinarias; los demás siguen preguntando.",
  },
  {
    mode: "full-access",
    label: "Acceso completo",
    description: "Permite comandos y ediciones sin preguntar.",
  },
]

export const DEFAULT_RUNTIME_MODE: RuntimeMode = "full-access"

export interface RuntimeModeChoice extends RuntimeModeInfo {
  readonly disabled: boolean
  readonly reason?: string
}

export function runtimeModeInfo(mode: RuntimeMode): RuntimeModeInfo {
  return RUNTIME_MODES.find((info) => info.mode === mode) ?? (RUNTIME_MODES[3] as RuntimeModeInfo)
}

function supports(supported: readonly RuntimeMode[], mode: RuntimeMode): boolean {
  return supported.length === 0 || supported.includes(mode)
}

export function runtimeModeChoices(
  supported: readonly RuntimeMode[],
  providerName: string,
): readonly RuntimeModeChoice[] {
  return RUNTIME_MODES.map((info) =>
    supports(supported, info.mode)
      ? { ...info, disabled: false }
      : { ...info, disabled: true, reason: `${providerName} no admite este modo` },
  )
}

export function resolveRuntimeMode(
  current: RuntimeMode,
  supported: readonly RuntimeMode[],
): RuntimeMode {
  if (supports(supported, current)) return current
  return RUNTIME_MODES.find((info) => supported.includes(info.mode))?.mode ?? current
}
