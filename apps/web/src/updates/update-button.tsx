import type { AppUpdateState } from "@aivora/contracts"
import { type ComponentProps, type JSX, useState } from "react"

import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

import { InstallUpdateDialog } from "./install-update-dialog"
import { UpdateIcon } from "./update-icon"
import { offersUpdate, showsUpdateButton, updateLabel, updateTooltip } from "./update-model"
import { UpdateNotes } from "./update-notes"
import { useAppUpdate } from "./use-app-update"

function IconButton({
  state,
  disabled,
  ...props
}: ComponentProps<"button"> & {
  readonly state: AppUpdateState
  readonly disabled: boolean
}): JSX.Element {
  const offered = offersUpdate(state)
  return (
    <button
      {...props}
      type="button"
      aria-label={updateLabel(state)}
      aria-disabled={disabled || undefined}
      className={cn(
        "inline-flex size-8 items-center justify-center rounded-full outline-hidden ring-ring transition-colors focus-visible:ring-2 focus-visible:ring-inset",
        disabled ? "cursor-not-allowed" : "cursor-pointer",
        offered
          ? cn("bg-surface-control text-sidebar-foreground", !disabled && "hover:bg-surface-hover")
          : cn(
              "text-(--ink-200)",
              !disabled && "hover:bg-surface-hover hover:text-sidebar-foreground",
            ),
        disabled && !offered && "opacity-60",
      )}
    >
      <UpdateIcon status={state.status} downloadPercent={state.downloadPercent} />
    </button>
  )
}

export function UpdateButton(): JSX.Element | null {
  const update = useAppUpdate()
  const { state, action, confirming, press } = update
  const [notesOpen, setNotesOpen] = useState(false)
  if (state === null || !showsUpdateButton(state)) return null
  const button = <IconButton state={state} disabled={action === null} onClick={press} />
  return (
    <div className="ms-auto shrink-0" data-slot-name="update-button">
      {offersUpdate(state) && state.notes.items.length > 0 ? (
        <HoverCard
          open={notesOpen && !confirming}
          onOpenChange={setNotesOpen}
          openDelay={300}
          closeDelay={150}
        >
          <HoverCardTrigger
            asChild
            onFocus={(event) => {
              if (!event.currentTarget.matches(":focus-visible")) event.preventDefault()
            }}
          >
            {button}
          </HoverCardTrigger>
          <HoverCardContent
            side="top"
            aria-label="Notas de la actualización"
            className="w-fit px-2 py-1 text-xs"
            onPointerDownOutside={(event) => {
              const pressed = event.target
              if (pressed instanceof Element && pressed.closest("[data-slot=hover-card-trigger]")) {
                event.preventDefault()
              }
            }}
          >
            <UpdateNotes state={state} />
          </HoverCardContent>
        </HoverCard>
      ) : (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>{button}</TooltipTrigger>
            <TooltipContent side="top">
              <div className="text-left">
                <div className="font-medium">{updateTooltip(state)}</div>
                {state.message === null ? null : <div>{state.message}</div>}
              </div>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
      <InstallUpdateDialog update={update} />
    </div>
  )
}
