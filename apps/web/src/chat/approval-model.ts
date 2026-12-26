import type {
  ApprovalDecision,
  ApprovalOption,
  ApprovalRequestKind,
  FullAccessOverride,
} from "@aivora/contracts"

import type { RequestResponse } from "./use-request-responder"

export const APPROVAL_PENDING_LABEL = "Esperando aprobación"
export const FULL_ACCESS_LINK = "¿Por qué me preguntan esto?"
export const SCROLL_HINT = "Desplázate para leerlo completo."
export const MORE_OPTIONS_LABEL = "Más opciones de aprobación"
export const MORE_LABEL = "Más"

const TITLES: Record<ApprovalRequestKind, string> = {
  command: "Aprobación de comando",
  "file-change": "Aprobación de cambio de archivo",
  "file-read": "Aprobación de lectura de archivo",
  permission: "Aprobación de permiso de la app",
  "mcp-elicitation": "Solicitud de acceso a la app",
}

const LABELS: Record<ApprovalRequestKind, string> = {
  command: "Comando",
  "file-change": "Cambio de archivo",
  "file-read": "Archivo a leer",
  permission: "Solicitud de permiso",
  "mcp-elicitation": "Solicitud de acceso",
}

export const FULL_ACCESS_EXPLANATIONS: Record<FullAccessOverride, string> = {
  ask_rule:
    "Acceso completo omite las aprobaciones, pero una regla de preguntar en la configuración propia del agente coincide con esta acción, así que sigue preguntando. Quita o acota esa regla para dejar de ver estas peticiones.",
  provider_check:
    "Acceso completo omite las aprobaciones, pero el agente aún se detiene en algunas comprobaciones de seguridad propias que ningún ajuste puede omitir, como un borrado cuya ruta no puede verificar.",
}

const ENGLISH_DEFAULTS: Record<ApprovalDecision, string> = {
  accept: "accept",
  acceptForSession: "accept for session",
  acceptAlways: "always accept",
  decline: "decline",
  cancel: "cancel",
}

const SPANISH_DEFAULTS: Record<ApprovalDecision, string> = {
  accept: "Aprobar",
  acceptForSession: "Permitir siempre en esta sesión",
  acceptAlways: "Permitir siempre",
  decline: "Rechazar",
  cancel: "Cancelar",
}

const LONG_TEXT_LINES = 8
const LONG_TEXT_CHARS = 400

export interface SplitOptions {
  readonly decline: ApprovalOption | null
  readonly accept: ApprovalOption | null
  readonly more: readonly ApprovalOption[]
}

export function approvalTitle(kind: ApprovalRequestKind): string {
  return TITLES[kind]
}

export function approvalLabel(kind: ApprovalRequestKind): string {
  return LABELS[kind]
}

export function splitOptions(options: readonly ApprovalOption[]): SplitOptions {
  const decline = options.find((option) => option.decision === "decline") ?? null
  const accept = options.find((option) => option.decision === "accept") ?? null
  return {
    decline,
    accept,
    more: options.filter((option) => option !== decline && option !== accept),
  }
}

export function optionLabel(option: ApprovalOption): string {
  const label = option.label.trim()
  if (label === "" || label.toLowerCase() === ENGLISH_DEFAULTS[option.decision]) {
    return SPANISH_DEFAULTS[option.decision]
  }
  return option.label
}

export function outcomeLabel(response: RequestResponse | null, expired: boolean): string | null {
  if (expired) return "Expirado"
  if (response === null || response.kind === "answers") return null
  if (response.kind === "cancel") return "Cancelado"
  switch (response.decision) {
    case "accept":
    case "acceptAlways":
      return "Aprobado"
    case "acceptForSession":
      return "Aprobado para la sesión"
    case "decline":
      return "Rechazado"
    case "cancel":
      return "Cancelado"
  }
}

export function responseForOption(option: ApprovalOption): RequestResponse {
  return { kind: "decision", decision: option.decision }
}

export function needsScrollHint(text: string): boolean {
  return text.length > LONG_TEXT_CHARS || text.split("\n").length > LONG_TEXT_LINES
}
