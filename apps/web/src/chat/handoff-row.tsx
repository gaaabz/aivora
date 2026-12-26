import { ArrowLeftRight } from "lucide-react"
import type { JSX, ReactNode } from "react"

import { cn } from "@/lib/utils"

import type { HandoffEndpoint } from "./handoff-model"
import { Logo } from "./model-picker-rail"

export interface HandoffRowProps {
  readonly label: string
  readonly from: readonly HandoffEndpoint[]
  readonly to: HandoffEndpoint
  readonly failed?: boolean
}

function Endpoint({ endpoint }: { readonly endpoint: HandoffEndpoint }): JSX.Element {
  return (
    <span className="inline-flex items-center gap-2">
      <Logo provider={endpoint.providerId} size={14} />
      <span>{endpoint.label}</span>
    </span>
  )
}

export function HandoffRow({ label, from, to, failed = false }: HandoffRowProps): JSX.Element {
  const keyOf = (endpoint: HandoffEndpoint): string =>
    `${endpoint.providerId}:${endpoint.instanceId ?? endpoint.providerId}:${endpoint.model ?? ""}:${endpoint.label}`
  const parts: ReactNode[] = from.flatMap((endpoint, index) => {
    const key = keyOf(endpoint)
    const node = <Endpoint key={key} endpoint={endpoint} />
    return index === 0 ? [node] : [<span key={`sep:${key}`}>{", "}</span>, node]
  })
  parts.push(<span key="arrow">{" → "}</span>)
  parts.push(<Endpoint key="to" endpoint={to} />)
  return (
    <div
      data-slot-name="handoff-row"
      data-danger={failed || undefined}
      className={cn(
        "flex items-center gap-3 text-xs before:h-px before:flex-1 before:bg-white/[0.06] after:h-px after:flex-1 after:bg-white/[0.06]",
        failed ? "text-danger" : "text-(--ink-250)",
      )}
    >
      <span className="flex flex-none items-center gap-2">
        <ArrowLeftRight aria-hidden="true" strokeWidth={1.7} className="size-4" />
        <span>{label}</span>
        <span className="flex items-center gap-2">{parts}</span>
      </span>
    </div>
  )
}
