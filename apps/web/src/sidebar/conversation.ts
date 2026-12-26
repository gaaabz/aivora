import type { Provider } from "@/layout/provider-logo"

export type ConversationStatus = "working" | "waiting" | "input" | "done"

export interface Conversation {
  readonly id: string
  readonly title: string
  readonly time: string
  readonly status: ConversationStatus
  readonly providers: readonly Provider[]
  readonly clientName?: string
}

export interface ConversationClient {
  readonly name: string
  readonly initials: string
  readonly color: string
}

export interface ConversationGroup {
  readonly id: string
  readonly section?: "working" | "all"
  readonly client: ConversationClient
  readonly conversations: readonly Conversation[]
}
