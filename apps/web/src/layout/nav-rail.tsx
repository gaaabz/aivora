import {
  CalendarDays,
  Image as ImageIcon,
  type LucideIcon,
  MessageSquare,
  SlidersVertical,
  SquareCheck,
} from "lucide-react"
import type { JSX } from "react"

import { SettingsDialog, SettingsTrigger } from "@/ajustes/settings-dialog"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

import { UsageRings } from "./usage-rings"
import { useActiveView } from "./view-context"
import { VIEWS, type View } from "./views"

const VIEW_ICONS: Record<View, LucideIcon> = {
  chat: MessageSquare,
  contenido: CalendarDays,
  graficas: ImageIcon,
  tareas: SquareCheck,
}

const RAIL_BUTTON =
  "size-10 rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-surface-hover hover:text-foreground focus-visible:border-transparent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background [&_svg:not([class*='size-'])]:size-5"

function RailTooltip({
  label,
  children,
}: {
  readonly label: string
  readonly children: JSX.Element
}): JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function NavRail(): JSX.Element {
  const { view, setView } = useActiveView()

  return (
    <TooltipProvider>
      <nav
        className="flex shrink-0 flex-col items-center gap-1 pt-3"
        style={{ width: "var(--layout-rail)" }}
        data-slot-name="rail"
        aria-label="Navegación"
      >
        {VIEWS.map((definition) => {
          const Icon = VIEW_ICONS[definition.id]
          const active = definition.id === view
          return (
            <RailTooltip key={definition.id} label={definition.label}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={definition.label}
                aria-current={active ? "page" : undefined}
                className={cn(
                  RAIL_BUTTON,
                  active &&
                    "relative bg-brand-tint before:absolute before:inset-y-2 before:-left-2 before:w-[3px] before:rounded-full before:bg-brand text-brand hover:bg-brand-tint hover:text-brand dark:hover:bg-brand-tint",
                )}
                onClick={() => setView(definition.id)}
              >
                <Icon strokeWidth={1.7} aria-hidden="true" />
              </Button>
            </RailTooltip>
          )
        })}
        <div className="mt-auto flex flex-col items-center" data-slot-name="rail-footer">
          <UsageRings />
          <Separator className="mt-1 w-6" />
          <div className="flex h-12 items-center">
            <SettingsDialog>
              <RailTooltip label="Ajustes">
                <SettingsTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Ajustes"
                    className={RAIL_BUTTON}
                  >
                    <SlidersVertical strokeWidth={1.7} aria-hidden="true" />
                  </Button>
                </SettingsTrigger>
              </RailTooltip>
            </SettingsDialog>
          </div>
        </div>
      </nav>
    </TooltipProvider>
  )
}
