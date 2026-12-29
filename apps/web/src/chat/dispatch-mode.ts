export type DispatchMode = "send" | "steer" | "queue"

export type FollowUpBehavior = "steer" | "queue"

export interface DispatchInput {
  readonly running: boolean
  readonly supportsSteer: boolean
  readonly followUpBehavior?: FollowUpBehavior
  readonly modifier?: boolean
}

export function resolveComposerDispatchMode(input: DispatchInput): DispatchMode {
  if (!input.running) return "send"
  if (!input.supportsSteer) return "queue"
  const preferred: FollowUpBehavior = input.followUpBehavior ?? "steer"
  if (input.modifier !== true) return preferred
  return preferred === "steer" ? "queue" : "steer"
}

export const SUBMIT_LABELS = {
  resume: "Reanudar hilo",
  update: "Actualizar mensaje en cola",
  queue: "Encolar mensaje",
  steer: "Dirigir mensaje",
  send: "Enviar mensaje",
} as const

export interface SubmitLabelInput {
  readonly mode: DispatchMode
  readonly running: boolean
  readonly editingQueued: boolean
  readonly queueHeld: boolean
  readonly draftEmpty: boolean
}

export function submitLabel(input: SubmitLabelInput): string {
  if (input.queueHeld && input.draftEmpty && !input.running) return SUBMIT_LABELS.resume
  if (input.editingQueued) return SUBMIT_LABELS.update
  if (input.mode === "queue") return SUBMIT_LABELS.queue
  if (input.mode === "steer" && input.running) return SUBMIT_LABELS.steer
  return SUBMIT_LABELS.send
}

export const SUBMIT_STATUS = {
  disconnected: "Entorno desconectado",
  held: "Enviando cuando esté listo",
  preparing: "Preparando espacio de trabajo",
  updating: "Actualizando mensaje en cola",
  sending: "Enviando mensaje",
} as const

export interface SubmitTooltipInput {
  readonly label: string
  readonly running: boolean
  readonly supportsSteer: boolean
  readonly followUpBehavior?: FollowUpBehavior
  readonly modifierLabel: string
  readonly shortcut?: string
  readonly status?: string
}

export function submitTooltip(input: SubmitTooltipInput): string {
  if (input.status !== undefined) return input.status
  if (!input.running || !input.supportsSteer) return input.label
  const steerFirst = (input.followUpBehavior ?? "steer") === "steer"
  const [primary, alternate] = steerFirst ? ["dirigir", "encolar"] : ["encolar", "dirigir"]
  const trigger =
    input.shortcut === undefined
      ? `${input.modifierLabel}-clic`
      : `${input.modifierLabel}-clic o ${input.shortcut}`
  return `Clic para ${primary}, ${trigger} para ${alternate}`
}

export function currentPlatform(): string | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.platform
}

export function isMacPlatform(platform: string | undefined): boolean {
  return platform !== undefined && /mac|iphone|ipad/i.test(platform)
}

export function modifierLabel(platform: string | undefined): string {
  return isMacPlatform(platform) ? "⌘" : "Ctrl"
}

export function hasDispatchModifier(
  event: { readonly metaKey: boolean; readonly ctrlKey: boolean },
  platform: string | undefined,
): boolean {
  return isMacPlatform(platform) ? event.metaKey : event.ctrlKey
}
