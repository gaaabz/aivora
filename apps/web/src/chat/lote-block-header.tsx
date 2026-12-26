import type { LucideIcon } from "lucide-react"
import type { JSX, ReactNode } from "react"

export interface LoteBlockHeaderProps {
  readonly icon: LucideIcon
  readonly title: string
  readonly action: ReactNode
  readonly children: ReactNode
}

export function LoteBlockHeader({
  icon: Icon,
  title,
  action,
  children,
}: LoteBlockHeaderProps): JSX.Element {
  return (
    <header className="flex flex-wrap items-center gap-3 border-b border-line-1 bg-surface-card px-4 py-3">
      <span className="flex size-10 flex-none items-center justify-center rounded-lg border border-line-1 bg-(--ink-550) text-(--ink-150)">
        <Icon aria-hidden="true" strokeWidth={1.7} className="size-5" />
      </span>
      <div className="flex min-w-48 flex-1 flex-col">
        <h3 className="m-0 text-sm font-semibold text-(--ink-50)">{title}</h3>
        <div className="text-xs text-(--ink-250)">{children}</div>
      </div>
      {action}
    </header>
  )
}
