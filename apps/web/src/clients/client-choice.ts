import type { ClientsState } from "./clients-store"

export const ALL_CLIENTS = ":all"
export const NO_CLIENT = ":none"
export const MISSING_CLIENT = ":missing"

export const NO_CLIENT_LABEL = "Sin cliente"
export const ALL_CLIENTS_LABEL = "Todos los clientes"
export const MISSING_CLIENT_LABEL = "Cliente no disponible"

function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
}

export function matchClient(_value: string, search: string, keywords?: string[]): number {
  return fold((keywords ?? []).join(" ")).includes(fold(search.trim())) ? 1 : 0
}

export function clientFilterLabel(
  filter: string,
  { clients, status }: Pick<ClientsState, "clients" | "status">,
): string {
  if (filter === ALL_CLIENTS) return ALL_CLIENTS_LABEL
  if (filter === NO_CLIENT) return NO_CLIENT_LABEL
  const client = clients.find(({ id }) => id === filter)
  return client?.name ?? (status === "loading" ? "Cargando…" : MISSING_CLIENT_LABEL)
}

export function passesClientFilter(filter: string, clientId: string | undefined): boolean {
  return filter === ALL_CLIENTS || (clientId ?? NO_CLIENT) === filter
}
