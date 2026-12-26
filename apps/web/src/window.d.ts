import type { AivoraBridge } from "@aivora/contracts"

declare global {
  interface Window {
    /** Exposed by the preload script; the only desktop capability the view has. */
    readonly aivora: AivoraBridge
  }
}
