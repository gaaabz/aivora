import type { Piece, PieceNetwork } from "@aivora/contracts"

import {
  ALL_CLIENTS_LABEL,
  MISSING_CLIENT,
  MISSING_CLIENT_LABEL,
  NO_CLIENT,
  NO_CLIENT_LABEL,
} from "@/clients/client-choice"
import type { ClientsState } from "@/clients/clients-store"

import type { CalendarClient, CalendarEvent } from "./calendar-model"

type Directory = Pick<ClientsState, "clients" | "status">

const HIDDEN_KEY = "aivora.calendar-hidden-clients"

export function readHiddenClients(storage: Storage | undefined): readonly string[] {
  try {
    const stored: unknown = JSON.parse(storage?.getItem(HIDDEN_KEY) ?? "[]")
    return Array.isArray(stored) ? stored.filter((id) => typeof id === "string") : []
  } catch {
    return []
  }
}

export function saveHiddenClients(storage: Storage | undefined, hidden: readonly string[]): void {
  try {
    storage?.setItem(HIDDEN_KEY, JSON.stringify(hidden))
  } catch {}
}

export function toggled<T>(items: readonly T[], item: T): readonly T[] {
  return items.includes(item) ? items.filter((other) => other !== item) : [...items, item]
}

export function clientKey(clientId: string | undefined, { clients, status }: Directory): string {
  if (clientId === undefined) return NO_CLIENT
  if (status === "loading" || clients.some(({ id }) => id === clientId)) return clientId
  return MISSING_CLIENT
}

export interface ClientOption {
  readonly id: string
  readonly label: string
  readonly client?: CalendarClient
  readonly count: number
}

export function clientOptions(
  pieces: readonly Piece[],
  directory: Directory,
): readonly ClientOption[] {
  const counts = new Map<string, number>()
  for (const { clientId } of pieces) {
    const key = clientKey(clientId, directory)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const extras = [
    { id: NO_CLIENT, label: NO_CLIENT_LABEL },
    { id: MISSING_CLIENT, label: MISSING_CLIENT_LABEL },
  ]
  return [
    ...directory.clients.map((client) => ({
      id: client.id,
      label: client.name,
      client,
      count: counts.get(client.id) ?? 0,
    })),
    ...extras.flatMap((extra) => {
      const count = counts.get(extra.id)
      return count === undefined ? [] : [{ ...extra, count }]
    }),
  ]
}

export function chosenOptions(
  options: readonly ClientOption[],
  hidden: readonly string[],
): readonly ClientOption[] {
  return options.filter(({ id }) => !hidden.includes(id))
}

export function clientChoiceLabel(
  options: readonly ClientOption[],
  hidden: readonly string[],
): string {
  const chosen = chosenOptions(options, hidden)
  if (chosen.length === options.length) return ALL_CLIENTS_LABEL
  if (chosen.length === 0) return "Ningún cliente"
  return chosen.length === 1 && chosen[0] !== undefined
    ? chosen[0].label
    : `${chosen.length} clientes`
}

const NETWORKS: readonly PieceNetwork[] = ["instagram", "facebook", "tiktok"]

export function calendarNetworks(pieces: readonly Piece[]): readonly PieceNetwork[] {
  return pieces.some(({ network }) => network === "linkedin") ? [...NETWORKS, "linkedin"] : NETWORKS
}

export function periodSummary(events: readonly CalendarEvent[]): string {
  if (events.length === 0) return "Sin publicaciones"
  const drafts = events.filter(({ status }) => status === "draft").length
  const total = `${events.length} ${events.length === 1 ? "publicación" : "publicaciones"}`
  return drafts === 0 ? total : `${total} · ${drafts} ${drafts === 1 ? "borrador" : "borradores"}`
}
