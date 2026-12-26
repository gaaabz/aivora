import type { ComponentProps, JSX } from "react"

import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

export interface SidebarIconButtonProps extends ComponentProps<"button"> {
  readonly label: string
}

export function SidebarIconButton({
  label,
  className,
  ...props
}: SidebarIconButtonProps): JSX.Element {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            {...props}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            className={cn(
              "rounded-lg text-(--ink-200) hover:bg-surface-hover hover:text-foreground",
              className,
            )}
          />
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
