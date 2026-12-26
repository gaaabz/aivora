import { Search, SquarePen } from "lucide-react"
import type { JSX, ReactNode } from "react"

import { isMacPlatform } from "@/chat/dispatch-mode"
import { Button } from "@/components/ui/button"
import { SidebarIconButton } from "@/sidebar/sidebar-icon-button"

export interface SidebarHeaderProps {
  readonly onSearch?: () => void
  readonly onNewChat?: () => void
  readonly platform?: string | undefined
  readonly children?: ReactNode
}

export function SidebarHeader({
  onSearch,
  onNewChat,
  platform,
  children,
}: SidebarHeaderProps): JSX.Element {
  const mac = isMacPlatform(platform)
  return (
    <div className="flex flex-none items-center gap-1 px-2 pt-3 pb-2">
      <Button
        type="button"
        variant="ghost"
        aria-label="Buscar"
        aria-keyshortcuts={mac ? "Meta+K" : "Control+K"}
        className="group/search h-9 min-w-0 flex-1 justify-start gap-2 rounded-lg pr-2 pl-3 text-sm font-normal text-(--ink-200) hover:bg-surface-card"
        onClick={onSearch}
      >
        <Search strokeWidth={1.8} aria-hidden="true" className="size-4" />
        <span className="flex-1 text-left">Buscar</span>
        <kbd className="rounded-sm border border-line-2 bg-surface-card px-1 py-1 font-mono text-xs opacity-0 group-hover/search:opacity-100 group-focus-visible/search:opacity-100">
          {mac ? "⌘K" : "Ctrl+K"}
        </kbd>
      </Button>
      {children}
      <SidebarIconButton label="Nuevo chat" onClick={onNewChat}>
        <SquarePen strokeWidth={1.8} aria-hidden="true" />
      </SidebarIconButton>
    </div>
  )
}
