import type { JSX } from "react"

import { type Provider, ProviderLogo } from "@/layout/provider-logo"

const NAMES: Record<Provider, string> = {
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
  opencode: "OpenCode",
}

export function providerStackLabel(providers: readonly Provider[]): string {
  const names = providers.map((provider) => NAMES[provider]).join(", ")
  return providers.length > 1 ? `${names} (actual)` : names
}

export function ProviderStack({
  providers,
}: {
  readonly providers: readonly Provider[]
}): JSX.Element | null {
  const current = providers.at(-1)
  if (current === undefined) return null
  const label = providerStackLabel(providers)
  return (
    <span role="img" aria-label={label} title={label} className="ml-auto inline-flex shrink-0">
      <span aria-hidden="true" className="pointer-events-none inline-flex items-center">
        {providers.slice(0, -1).map((provider) => (
          <span
            key={provider}
            className="-mr-1.5 inline-flex shrink-0 [mask-image:radial-gradient(circle_at_0.78125rem_50%,transparent_0.5625rem,black_0.59375rem)]"
          >
            <span className="inline-flex opacity-35 grayscale">
              <ProviderLogo provider={provider} size={12} tile={false} />
            </span>
          </span>
        ))}
        <span className="inline-flex shrink-0 opacity-60">
          <ProviderLogo provider={current} size={14} tile={false} />
        </span>
      </span>
    </span>
  )
}
