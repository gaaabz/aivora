import type { Client, SessionThreadSummary } from "@aivora/contracts"

import { clientTint } from "@/clients/clients-store"
import { VIEWS, type View } from "@/layout/views"

export interface PaletteAction {
  readonly kind: "action"
  readonly key: string
  readonly label: string
  readonly hint: string
}

export interface PaletteSection {
  readonly kind: "section"
  readonly key: string
  readonly id: View
  readonly label: string
  readonly hint: string
}

export interface PaletteConversation {
  readonly kind: "conversation"
  readonly key: string
  readonly id: string
  readonly label: string
  readonly hint: string
  readonly client?: Client
}

export interface PaletteClient {
  readonly kind: "client"
  readonly key: string
  readonly id: string
  readonly label: string
  readonly hint: string
  readonly initials: string
  readonly color: string
  readonly tint: string
}

export type PaletteItem = PaletteAction | PaletteSection | PaletteClient | PaletteConversation

export interface PaletteSources {
  readonly clients?: readonly Client[]
  readonly threads?: readonly Pick<SessionThreadSummary, "id" | "title" | "clientId">[]
}

export interface PaletteGroup {
  readonly id: "actions" | "sections" | "clients" | "conversations"
  readonly label: string
  readonly items: readonly PaletteItem[]
}

const SECTION_HINT = "Sección"

function allGroups({ clients = [], threads = [] }: PaletteSources): readonly PaletteGroup[] {
  return [
    {
      id: "actions",
      label: "Acciones",
      items: [{ kind: "action", key: "action:new-chat", label: "Nuevo chat", hint: "" }],
    },
    {
      id: "sections",
      label: "Ir a",
      items: VIEWS.map<PaletteSection>((view) => ({
        kind: "section",
        key: `section:${view.id}`,
        id: view.id,
        label: view.label,
        hint: SECTION_HINT,
      })),
    },
    {
      id: "clients",
      label: "Clientes",
      items: clients.map<PaletteClient>((client) => ({
        kind: "client",
        key: `client:${client.id}`,
        id: client.id,
        label: client.name,
        hint: "Cliente",
        initials: client.initials,
        color: client.color,
        tint: clientTint(client.color),
      })),
    },
    {
      id: "conversations",
      label: "Conversaciones",
      items: threads.map<PaletteConversation>((thread) => {
        const client = clients.find(({ id }) => id === thread.clientId)
        return {
          kind: "conversation",
          key: `conversation:${thread.id}`,
          id: thread.id,
          label: thread.title,
          hint: client?.name ?? "Conversación",
          ...(client === undefined ? {} : { client }),
        }
      }),
    },
  ]
}

export function filterPalette(
  query: string,
  sources: PaletteSources = {},
): readonly PaletteGroup[] {
  const needle = query.toLowerCase().trim()
  return allGroups(sources)
    .map((group) => ({
      ...group,
      items: group.items.filter(
        (item) => needle === "" || `${item.label} ${item.hint}`.toLowerCase().includes(needle),
      ),
    }))
    .filter((group) => group.items.length > 0)
}

export interface PaletteActions {
  readonly setView: (view: View) => void
  readonly setActiveConversationId: (id: string | null) => void
  readonly pickClient: (id: string) => void
  readonly startChat: () => void
}

export function selectPaletteItem(item: PaletteItem, actions: PaletteActions): void {
  if (item.kind === "action") {
    actions.startChat()
    return
  }
  if (item.kind === "client") {
    actions.pickClient(item.id)
    actions.setView("chat")
    return
  }
  if (item.kind === "conversation") {
    actions.setActiveConversationId(item.id)
    actions.setView("chat")
    return
  }
  actions.setView(item.id)
}

export interface PaletteShortcutEvent {
  readonly key: string
  readonly metaKey: boolean
  readonly ctrlKey: boolean
  readonly preventDefault: () => void
}

export const PALETTE_KEY = "k"

export function handlePaletteShortcut(event: PaletteShortcutEvent, toggle: () => void): void {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === PALETTE_KEY) {
    event.preventDefault()
    toggle()
  }
}
