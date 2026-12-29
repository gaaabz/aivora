import type { ModelOptionValue } from "@aivora/contracts"
import { Check, ChevronRight } from "lucide-react"
import type { JSX, KeyboardEvent } from "react"
import { useState } from "react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useTouch } from "@/lib/use-media"
import { cn } from "@/lib/utils"
import { type ModelControl, shortModelName } from "./model-options"

type SelectControl = Extract<ModelControl, { type: "select" }>
type BooleanControl = Extract<ModelControl, { type: "boolean" }>
type OnOption = (id: string, value: ModelOptionValue["value"]) => void

const DEFAULT_TAG = "Predeterminado"

function jumpToLetter(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.nativeEvent.isComposing || event.key.length !== 1) return
  if (event.ctrlKey || event.metaKey || event.altKey) return
  const letter = event.key.toLowerCase()
  const rows = [
    ...event.currentTarget.querySelectorAll<HTMLElement>("[role=radio]:not([disabled])"),
  ]
  rows.find((row) => row.textContent?.trim().toLowerCase().startsWith(letter))?.focus()
}

function EffortRow({
  control,
  choice,
}: {
  readonly control: SelectControl
  readonly choice: SelectControl["choices"][number]
}): JSX.Element {
  const checked = choice.id === control.value
  const touch = useTouch()
  const row = (
    <ToggleGroupItem
      value={choice.id}
      data-effort-row=""
      disabled={choice.unavailable}
      className={cn(
        "h-8 w-full flex-none justify-start gap-2 rounded-sm bg-transparent px-2 text-left text-sm font-normal text-(--ink-50) hover:bg-surface-hover hover:text-foreground focus-visible:bg-surface-hover data-[state=on]:bg-transparent disabled:opacity-50",
      )}
    >
      <span className="min-w-0 flex-1 truncate">
        {choice.unavailable ? `${choice.label} · No disponible` : choice.label}
      </span>
      {choice.isDefault ? (
        <span className={cn("text-xs text-(--ink-250)", checked ? "sr-only" : "")}>
          {DEFAULT_TAG}
        </span>
      ) : null}
      {checked ? (
        <Check strokeWidth={2.2} aria-hidden="true" className="size-3.5 text-(--ink-150)" />
      ) : null}
    </ToggleGroupItem>
  )
  if (choice.description === undefined) return row
  if (touch) {
    return (
      <>
        {row}
        <p className="m-0 px-2 pb-1 text-xs text-(--ink-250)">{choice.description}</p>
      </>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{row}</TooltipTrigger>
      <TooltipContent side="right" className="max-w-56">
        {choice.description}
      </TooltipContent>
    </Tooltip>
  )
}

function MenuRow({
  control,
  onOption,
}: {
  readonly control: SelectControl
  readonly onOption: OnOption
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const current = control.choices.find((choice) => choice.id === control.value)
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-effort-row=""
          onKeyDown={(event) => {
            if (event.key !== "ArrowRight" || event.nativeEvent.isComposing) return
            event.preventDefault()
            event.stopPropagation()
            setOpen(true)
          }}
          className="touch-target flex w-full items-center min-h-8 gap-2 rounded-sm px-2 py-1 text-left outline-none hover:bg-surface-hover focus-visible:bg-surface-hover"
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-xs text-(--ink-200)">{control.label}</span>
            <span className="truncate text-(--ink-50)">{current?.label ?? control.value}</span>
          </span>
          <ChevronRight strokeWidth={2} aria-hidden="true" className="size-3.5 text-(--ink-250)" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="right"
        align="start"
        className="min-w-44"
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" || event.nativeEvent.isComposing) return
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
        }}
      >
        <DropdownMenuRadioGroup
          value={control.value}
          onValueChange={(value) => onOption(control.id, value)}
        >
          {control.choices.map((choice) => (
            <DropdownMenuRadioItem key={choice.id} value={choice.id} disabled={choice.unavailable}>
              <span className="flex-1">{choice.label}</span>
              {choice.isDefault ? (
                <span className="text-xs text-(--ink-250)">{DEFAULT_TAG}</span>
              ) : null}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SwitchRow({
  control,
  onOption,
}: {
  readonly control: BooleanControl
  readonly onOption: OnOption
}): JSX.Element {
  return (
    <div className="flex min-h-8 items-center gap-2 px-2 py-1">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-xs text-(--ink-200)">{control.label}</span>
        <span className="text-(--ink-50)">{control.value ? "Activado" : "Desactivado"}</span>
      </span>
      <Switch
        size="sm"
        data-effort-row=""
        checked={control.value}
        aria-label={control.label}
        onCheckedChange={(checked) => onOption(control.id, checked)}
      />
    </div>
  )
}

export interface EffortColumnProps {
  readonly modelName: string | undefined
  readonly effort: SelectControl | undefined
  readonly others: readonly ModelControl[]
  readonly onOption: OnOption
}

export function EffortColumn({
  modelName,
  effort,
  others,
  onOption,
}: EffortColumnProps): JSX.Element {
  const empty = effort === undefined && others.length === 0
  return (
    <div
      data-slot-name="effort-column"
      className="flex w-48 flex-none flex-col overflow-y-auto border-l border-line-1 max-sm:w-full max-sm:border-t max-sm:border-l-0"
    >
      <div className="mx-3 flex h-10 flex-none items-center justify-between gap-2 border-b border-line-2">
        <span className="max-w-2/3 flex-none truncate text-(--ink-200)">
          {effort?.label ?? "Opciones"}
        </span>
        {modelName === undefined ? null : (
          <span className="min-w-0 truncate whitespace-nowrap text-(--ink-200)">
            {shortModelName(modelName)}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-0.5 px-2 pt-2 pb-1">
        {empty ? (
          <p className="flex h-8 items-center px-2 text-(--ink-200)">Sin niveles de esfuerzo</p>
        ) : null}
        {effort === undefined ? null : (
          <ToggleGroup
            type="single"
            orientation="vertical"
            spacing={0.5}
            aria-label={effort.label}
            value={effort.value}
            onValueChange={(value) => {
              if (value !== "") onOption(effort.id, value)
            }}
            onKeyDown={jumpToLetter}
            className="w-full flex-col items-stretch gap-0.5"
          >
            {effort.choices.map((choice) => (
              <EffortRow key={choice.id} control={effort} choice={choice} />
            ))}
          </ToggleGroup>
        )}
        {others.length > 0 && effort !== undefined ? (
          <span aria-hidden="true" className="mx-2 my-1 h-px bg-line-2" />
        ) : null}
        {others.map((control) =>
          control.type === "select" ? (
            <MenuRow key={control.id} control={control} onOption={onOption} />
          ) : (
            <SwitchRow key={control.id} control={control} onOption={onOption} />
          ),
        )}
      </div>
    </div>
  )
}
