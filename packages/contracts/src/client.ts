import { ACCENT_COLOR_PATTERN } from "./provider-settings.ts"

export const CLIENT_LIMITS = {
  nameLength: 120,
  initialsLength: 3,
  brandNotesLength: 20_000,
  folderLength: 4096,
  accountLength: 120,
} as const

const CLIENT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/

export function isClientId(value: unknown): value is string {
  return typeof value === "string" && CLIENT_ID_PATTERN.test(value)
}

export interface Client {
  readonly id: string
  readonly name: string
  readonly initials: string
  readonly color: string
  readonly brandNotes: string
  readonly folder?: string
  readonly facebookAccount?: string
  readonly instagramAccount?: string
  readonly metaPageName?: string
}

export type ClientDraft = Omit<Client, "id" | "metaPageName"> & {
  readonly id?: string
  readonly unlinkMetaPage?: true
}

export type ClientParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string }

export type ClientsRefusalCode =
  | "malformed_request"
  | "unknown_client"
  | "clients_failed"
  | "backend_unreachable"
  | "no_backend"

export type ClientsOutcome =
  | { readonly ok: true; readonly clients: readonly Client[] }
  | {
      readonly ok: false
      readonly refusal: { readonly code: ClientsRefusalCode; readonly message: string }
    }

export interface ClientsBridge {
  listClients(): Promise<ClientsOutcome>
  saveClient(draft: ClientDraft): Promise<ClientsOutcome>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function accountOf(value: unknown): string | undefined {
  if (value === undefined) return ""
  const account = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : undefined
  return account !== undefined && account.length <= CLIENT_LIMITS.accountLength
    ? account
    : undefined
}

function refuse(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error }
}

export function isAccentColor(value: unknown): value is string {
  return typeof value === "string" && ACCENT_COLOR_PATTERN.test(value)
}

export function parseClientDraft(input: unknown): ClientParseResult<ClientDraft> {
  if (!isRecord(input)) return refuse("El cliente no es válido.")
  const { id, color, brandNotes } = input
  const name = typeof input.name === "string" ? input.name.trim() : ""
  const initials = typeof input.initials === "string" ? input.initials.trim() : ""
  if (id !== undefined && (typeof id !== "string" || !CLIENT_ID_PATTERN.test(id))) {
    return refuse("El identificador del cliente no es válido.")
  }
  if (name === "") return refuse("El nombre es obligatorio.")
  if (name.length > CLIENT_LIMITS.nameLength) {
    return refuse(`El nombre debe tener ${CLIENT_LIMITS.nameLength} caracteres o menos.`)
  }
  if (initials === "") return refuse("Las iniciales son obligatorias.")
  if ([...initials].length > CLIENT_LIMITS.initialsLength) {
    return refuse(`Las iniciales deben tener ${CLIENT_LIMITS.initialsLength} caracteres o menos.`)
  }
  if (!isAccentColor(color)) {
    return refuse("El color debe tener el formato #RRGGBB.")
  }
  if (typeof brandNotes !== "string") return refuse("Las notas de marca deben ser texto.")
  if (brandNotes.length > CLIENT_LIMITS.brandNotesLength) {
    return refuse(
      `Las notas de marca deben tener ${CLIENT_LIMITS.brandNotesLength} caracteres o menos.`,
    )
  }
  if (input.folder !== undefined && typeof input.folder !== "string") {
    return refuse("La carpeta debe ser una ruta.")
  }
  const folder = input.folder?.trim() ?? ""
  if (folder.length > CLIENT_LIMITS.folderLength || folder.includes("\0")) {
    return refuse("La ruta de la carpeta no es válida.")
  }
  const facebookAccount = accountOf(input.facebookAccount)
  const instagramAccount = accountOf(input.instagramAccount)
  if (facebookAccount === undefined || instagramAccount === undefined) {
    return refuse(
      `Las cuentas de Meta deben tener ${CLIENT_LIMITS.accountLength} caracteres o menos.`,
    )
  }
  return {
    ok: true,
    value: {
      ...(id === undefined ? {} : { id }),
      name,
      initials,
      color,
      brandNotes,
      ...(folder === "" ? {} : { folder }),
      ...(facebookAccount === "" ? {} : { facebookAccount }),
      ...(instagramAccount === "" ? {} : { instagramAccount }),
      ...(input.unlinkMetaPage === true ? { unlinkMetaPage: true } : {}),
    },
  }
}

export function parseClients(input: unknown): ClientParseResult<readonly Client[]> {
  if (!Array.isArray(input)) return refuse("La lista de clientes no es válida.")
  const clients = new Map<string, Client>()
  for (const entry of input) {
    const parsed = parseClientDraft(entry)
    if (!parsed.ok) return parsed
    const { id, unlinkMetaPage: _, ...fields } = parsed.value
    if (id === undefined) return refuse("Falta el identificador de un cliente.")
    if (clients.has(id)) return refuse("Hay dos clientes con el mismo identificador.")
    const metaPageName = accountOf((entry as Record<string, unknown>).metaPageName) ?? ""
    clients.set(id, { ...fields, id, ...(metaPageName === "" ? {} : { metaPageName }) })
  }
  return { ok: true, value: [...clients.values()] }
}
