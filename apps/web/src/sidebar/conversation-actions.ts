import { useState } from "react"

import { useActiveConversation } from "@/layout/conversation-context"

interface ConversationBridge {
  archive(threadId: string, archived: boolean): Promise<unknown>
  remove(threadId: string): Promise<unknown>
}

export type ConversationRequest =
  | { readonly kind: "archive" | "restore"; readonly id: string }
  | { readonly kind: "delete"; readonly id: string }

const FAILED = "No se pudo completar. Inténtalo de nuevo."

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function readConversationBridge(candidate: unknown): ConversationBridge | undefined {
  if (!isRecord(candidate) || !isRecord(candidate.session)) return undefined
  const { archive, remove } = candidate.session
  return typeof archive === "function" && typeof remove === "function"
    ? (candidate.session as unknown as ConversationBridge)
    : undefined
}

export async function requestConversationChange(
  candidate: unknown,
  { kind, id }: ConversationRequest,
): Promise<string | null> {
  const bridge = readConversationBridge(candidate)
  if (bridge === undefined) return FAILED
  try {
    const answer =
      kind === "delete" ? await bridge.remove(id) : await bridge.archive(id, kind === "archive")
    if (!isRecord(answer)) return FAILED
    if (answer.ok === true) return null
    const { refusal } = answer
    return isRecord(refusal) &&
      refusal.code === "validation_error" &&
      typeof refusal.message === "string"
      ? refusal.message
      : FAILED
  } catch {
    return FAILED
  }
}

export interface ConversationActions {
  readonly error: string | null
  readonly run: (request: ConversationRequest) => Promise<void>
}

export function useConversationActions(): ConversationActions {
  const { activeConversationId, setActiveConversationId } = useActiveConversation()
  const [error, setError] = useState<string | null>(null)
  return {
    error,
    run: async (request) => {
      setError(null)
      const failure = await requestConversationChange(window.aivora, request)
      setError(failure)
      if (failure === null && request.kind !== "restore" && request.id === activeConversationId) {
        setActiveConversationId(null)
      }
    },
  }
}
