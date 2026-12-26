import type { ProviderAdapter } from "../adapter.ts"

export function createAcpAdapter(delegate: ProviderAdapter): ProviderAdapter {
  return {
    provider: "acp",
    supportsProviderSwitching: true,
    start: (input) => delegate.start(input),
    resume: (input) => delegate.resume(input),
    sendTurn: (input) => delegate.sendTurn(input),
    ...(delegate.steer === undefined
      ? {}
      : {
          steer: async (threadId, text, attachments) => {
            await delegate.steer?.(threadId, text, attachments)
          },
        }),
    ...(delegate.hasBackgroundWork === undefined
      ? {}
      : {
          hasBackgroundWork: (threadId: string) => delegate.hasBackgroundWork?.(threadId) ?? false,
        }),
    interrupt: (threadId) => delegate.interrupt(threadId),
    respond: (threadId, requestId, response) => delegate.respond(threadId, requestId, response),
    close: (threadId) => delegate.close(threadId),
    events: (threadId) => delegate.events(threadId),
  }
}
