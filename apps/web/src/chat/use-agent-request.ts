import { promptTurn } from "./composer"
import { modelSelectionStore, NO_PROVIDER_MESSAGE, resolveSelection } from "./model-picker"
import { useProviders } from "./providers"
import { NO_SESSION_MESSAGE } from "./send"
import { useTurnSource } from "./use-turn-controls"

export interface AgentRequest {
  readonly running: boolean
  readonly send: (text: string) => Promise<string | undefined>
}

export function useAgentRequest(threadId: string): AgentRequest {
  const source = useTurnSource()
  const { providers } = useProviders()
  return {
    running: source?.snapshot.activeRunId != null,
    async send(text) {
      if (source === null) return NO_SESSION_MESSAGE
      const selection = resolveSelection(
        modelSelectionStore.forThread(threadId),
        providers,
        modelSelectionStore.owns(threadId),
      )
      if (selection === null) return NO_PROVIDER_MESSAGE
      source.setTurn?.(promptTurn(selection, providers))
      const result = await source.control.prompt(text, "queue")
      return result.ok ? undefined : (result.message ?? "No se pudo enviar el cambio.")
    },
  }
}
