import type { Client, ProviderId, RunStatus, SessionThreadSummary } from "@aivora/contracts"

import type { Preferences } from "@/ajustes/preferences"
import {
  ALL_CLIENTS,
  MISSING_CLIENT,
  MISSING_CLIENT_LABEL,
  NO_CLIENT,
  NO_CLIENT_LABEL,
  passesClientFilter,
} from "@/clients/client-choice"
import type { Provider } from "@/layout/provider-logo"
import type {
  Conversation,
  ConversationClient,
  ConversationGroup,
  ConversationStatus,
} from "@/sidebar/conversation"

const WITHOUT_CLIENT: ConversationClient & { readonly id: string } = {
  id: NO_CLIENT,
  name: NO_CLIENT_LABEL,
  initials: "–",
  color: "#A1A1AA",
}
const REMOVED_CLIENT: ConversationClient & { readonly id: string } = {
  id: MISSING_CLIENT,
  name: MISSING_CLIENT_LABEL,
  initials: "?",
  color: "#A1A1AA",
}

export function sidebarStatusOf(status: RunStatus): ConversationStatus {
  switch (status) {
    case "preparing":
    case "starting":
    case "running":
      return "working"
    case "waiting":
      return "input"
    case "queued":
      return "waiting"
    case "completed":
    case "interrupted":
    case "failed":
    case "cancelled":
      return "done"
  }
}

function hasLogo(provider: ProviderId): provider is ProviderId & Provider {
  return provider === "claude" || provider === "codex"
}

export function providerStackOf({
  providerId,
  usedProviderIds = [],
}: Pick<SessionThreadSummary, "providerId" | "usedProviderIds">): readonly Provider[] {
  if (!hasLogo(providerId)) return []
  return [...usedProviderIds.filter((used) => used !== providerId).filter(hasLogo), providerId]
}

export function relativeSessionTime(timestamp: string | null, now: number): string {
  if (timestamp === null) return ""
  const parsed = Date.parse(timestamp)
  if (!Number.isFinite(parsed)) return ""
  const diff = now - parsed
  if (diff < 60_000) return "ahora"
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

function updatedAtOf(thread: SessionThreadSummary): number {
  const parsed = Date.parse(thread.updatedAt ?? "")
  return Number.isFinite(parsed) ? parsed : 0
}

export type SidebarLayout = Pick<Preferences, "groupByClient" | "clientOrder" | "workingSection">

const BY_CLIENT: SidebarLayout = {
  groupByClient: true,
  clientOrder: "recent",
  workingSection: false,
}

const ACTIVE: readonly ConversationStatus[] = ["working", "input"]

function sectionOf(
  section: "working" | "all",
  name: string,
  conversations: readonly Conversation[],
): readonly ConversationGroup[] {
  if (conversations.length === 0) return []
  return [
    {
      id: `section:${section}`,
      section,
      client: { name, initials: "", color: "#60A5FA" },
      conversations,
    },
  ]
}

export function conversationGroupsOf(
  threads: readonly SessionThreadSummary[],
  clients: readonly Client[] = [],
  filter: string = ALL_CLIENTS,
  now: number = Date.now(),
  layout: SidebarLayout = BY_CLIENT,
): readonly ConversationGroup[] {
  const rows = threads
    .filter((thread) => thread.archivedAt === undefined)
    .filter((thread) => passesClientFilter(filter, thread.clientId))
    .sort((a, b) => updatedAtOf(b) - updatedAtOf(a))
    .map((thread) => {
      const client =
        thread.clientId === undefined
          ? WITHOUT_CLIENT
          : (clients.find(({ id }) => id === thread.clientId) ?? REMOVED_CLIENT)
      const conversation: Conversation = {
        id: thread.id,
        title: thread.title,
        time: relativeSessionTime(thread.updatedAt, now),
        status: sidebarStatusOf(thread.status),
        providers: providerStackOf(thread),
      }
      return { client, conversation, named: { ...conversation, clientName: client.name } }
    })
  const apart = (row: (typeof rows)[number]): boolean =>
    layout.workingSection && ACTIVE.includes(row.conversation.status)
  const working = sectionOf(
    "working",
    "Trabajando",
    rows.filter(apart).map(({ named }) => named),
  )
  const rest = rows.filter((row) => !apart(row))
  if (!layout.groupByClient) {
    return [
      ...working,
      ...sectionOf(
        "all",
        "Conversaciones",
        rest.map(({ named }) => named),
      ),
    ]
  }
  const groups = new Map<string, ConversationGroup & { readonly conversations: Conversation[] }>()
  for (const { client, conversation } of rest) {
    const group = groups.get(client.id) ?? { id: client.id, client, conversations: [] }
    groups.set(client.id, group)
    group.conversations.push(conversation)
  }
  const ordered = [...groups.values()].sort(
    (a, b) =>
      Number(a.id === NO_CLIENT) - Number(b.id === NO_CLIENT) ||
      (layout.clientOrder === "name" ? a.client.name.localeCompare(b.client.name, "es") : 0),
  )
  return [...working, ...ordered]
}
