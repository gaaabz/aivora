import type { ProviderId } from "@aivora/contracts"

export const BUDGET_MESSAGE =
  "La petición deja muy poco contexto para un traspaso entre proveedores. Acórtala o usa un modelo con más contexto; la petición actual no se ha truncado."
export const BACKGROUND_SOURCE_MESSAGE =
  "El proveedor anterior sigue ejecutando agentes o comandos en segundo plano y cambiar los terminaría. Espera a que terminen o pulsa Detener, y vuelve a enviar el mensaje."
export const BACKGROUND_DEST_MESSAGE =
  "El proveedor de destino aún tiene trabajo en segundo plano. Espera a que termine o deténlo antes de reintentar el traspaso."
export const UNCERTAIN_MESSAGE =
  "No se pudo confirmar si el historial de la conversación llegó al proveedor. Reintenta el turno para recuperar la sesión."

export function prepareMessage(runOrdinal: number): string {
  return `No se pudo preparar el traspaso de contexto del run ${runOrdinal} del hilo.`
}

export type DeliveryState = "pending" | "injected" | "inline"

export interface HandoffDeliveryRecord {
  continuationKey: string
  providerId: ProviderId
  instanceId?: string
  resumeId?: string
  state?: DeliveryState
  contextHandoffId?: string
  deliveredItemIds: string[]
  omittedItemIds: string[]
  pendingItemIds?: string[]
  pendingOmittedItemIds?: string[]
  pendingContext?: string
  deferredContext?: string
  deferredItemIds?: string[]
  deferredOmittedItemIds?: string[]
  deferredCoveredTo?: number
  uncertain?: boolean
  recoveryArmed?: boolean
}

export interface DeliveryPlan {
  readonly contextHandoffId: string
  readonly selectedIds: readonly string[]
  readonly omittedIds: readonly string[]
  readonly contextText: string
  readonly coveredTo: number
}

export function emptyDelivery(
  continuationKey: string,
  providerId: ProviderId,
  instanceId?: string,
): HandoffDeliveryRecord {
  return {
    continuationKey,
    providerId,
    ...(instanceId === undefined ? {} : { instanceId }),
    deliveredItemIds: [],
    omittedItemIds: [],
  }
}

export function isSlashCommandMessage(text: string): boolean {
  return /^\/[^\s/]+(?:\s|$)/.test(text)
}

export function withInlineContext(context: string, text: string): string {
  return `${context}\n\nUser message:\n${text}`
}

export function isMethodNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  return (error as { readonly code?: unknown }).code === -32601
}

export function filterUndelivered<T extends { readonly itemId: string }>(
  messages: readonly T[],
  deliveredItemIds: readonly string[],
): T[] {
  const delivered = new Set(deliveredItemIds)
  return messages.filter((message) => !delivered.has(message.itemId))
}

export function beginDelivery(record: HandoffDeliveryRecord, plan: DeliveryPlan): void {
  record.state = "pending"
  record.contextHandoffId = plan.contextHandoffId
  record.pendingItemIds = [...plan.selectedIds]
  record.pendingOmittedItemIds = [...plan.omittedIds]
  record.pendingContext = plan.contextText
  record.uncertain = false
  record.recoveryArmed = false
}

export function completeDelivery(record: HandoffDeliveryRecord, mode: "injected" | "inline"): void {
  const delivered = new Set(record.deliveredItemIds)
  for (const id of record.pendingItemIds ?? []) delivered.add(id)
  record.deliveredItemIds = [...delivered]
  const omitted = new Set(record.omittedItemIds)
  for (const id of record.pendingOmittedItemIds ?? []) omitted.add(id)
  record.omittedItemIds = [...omitted]
  record.state = mode
  delete record.pendingItemIds
  delete record.pendingOmittedItemIds
  delete record.pendingContext
  delete record.deferredContext
  delete record.deferredItemIds
  delete record.deferredOmittedItemIds
  delete record.deferredCoveredTo
  record.uncertain = false
  record.recoveryArmed = false
}

export function rollbackDelivery(record: HandoffDeliveryRecord): void {
  delete record.pendingItemIds
  delete record.pendingOmittedItemIds
  delete record.pendingContext
  delete record.state
  delete record.contextHandoffId
  record.uncertain = false
  record.recoveryArmed = false
}

export function deferDelivery(record: HandoffDeliveryRecord, plan: DeliveryPlan): void {
  record.deferredContext = plan.contextText
  record.deferredItemIds = [...plan.selectedIds]
  record.deferredOmittedItemIds = [...plan.omittedIds]
  record.deferredCoveredTo = plan.coveredTo
  record.contextHandoffId = plan.contextHandoffId
}

export function completeDeferred(record: HandoffDeliveryRecord): void {
  const delivered = new Set(record.deliveredItemIds)
  for (const id of record.deferredItemIds ?? []) delivered.add(id)
  record.deliveredItemIds = [...delivered]
  const omitted = new Set(record.omittedItemIds)
  for (const id of record.deferredOmittedItemIds ?? []) omitted.add(id)
  record.omittedItemIds = [...omitted]
  record.state = "inline"
  delete record.deferredContext
  delete record.deferredItemIds
  delete record.deferredOmittedItemIds
  delete record.deferredCoveredTo
}

export function markPendingUncertain(record: HandoffDeliveryRecord): void {
  record.state = "pending"
  record.uncertain = true
}

export function armRecovery(record: HandoffDeliveryRecord): void {
  record.recoveryArmed = true
}

export function resetDelivery(record: HandoffDeliveryRecord): void {
  record.deliveredItemIds = []
  record.omittedItemIds = []
  delete record.state
  delete record.pendingItemIds
  delete record.pendingOmittedItemIds
  delete record.pendingContext
  delete record.deferredContext
  delete record.deferredItemIds
  delete record.deferredOmittedItemIds
  delete record.deferredCoveredTo
  delete record.resumeId
  record.uncertain = false
  record.recoveryArmed = false
}
