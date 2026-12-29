import type { ModelOptionValue, ProviderStatus, RuntimeMode } from "@aivora/contracts"
import {
  ChevronUp,
  Feather,
  Lock,
  type LucideIcon,
  ShieldCheck,
  ShieldOff,
  Workflow,
  Zap,
} from "lucide-react"
import type { JSX, ReactNode } from "react"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useTouch } from "@/lib/use-media"
import { cn } from "@/lib/utils"
import type { ModelControl } from "./model-options"
import { runtimeModeChoices, runtimeModeInfo } from "./runtime-modes"

export const MODE_ICONS: Readonly<Record<RuntimeMode, LucideIcon>> = {
  "approval-required": Lock,
  "auto-accept-edits": Feather,
  auto: ShieldCheck,
  "full-access": ShieldOff,
}

export interface RuntimeModePanelProps {
  readonly current: RuntimeMode
  readonly preview: RuntimeMode
  readonly supported: readonly RuntimeMode[]
  readonly providerName: string
  readonly onPreview: (mode: RuntimeMode) => void
  readonly onPick: (mode: RuntimeMode) => void
}

export function RuntimeModePanel({
  current,
  preview,
  supported,
  providerName,
  onPreview,
  onPick,
}: RuntimeModePanelProps): JSX.Element {
  const choices = runtimeModeChoices(supported, providerName)
  const previewed = choices.find((choice) => choice.mode === preview)
  const shown = previewed ?? runtimeModeInfo(preview)
  return (
    <div data-slot-name="runtime-modes" className="flex w-72 flex-col gap-2 p-3">
      <p className="text-xs font-medium text-(--ink-250)">Permisos</p>
      <ToggleGroup
        type="single"
        aria-label="Permisos"
        value={current}
        className="flex w-full gap-1 rounded-lg bg-surface-hover p-1"
      >
        {choices.map((choice) => {
          const Icon = MODE_ICONS[choice.mode]
          const checked = choice.mode === current
          return (
            <ToggleGroupItem
              key={choice.mode}
              value={choice.mode}
              aria-label={choice.label}
              disabled={choice.disabled}
              onMouseEnter={() => onPreview(choice.mode)}
              onFocus={() => onPreview(choice.mode)}
              onClick={() => onPick(choice.mode)}
              className={cn(
                "h-8 min-w-0 flex-1 rounded-md bg-transparent p-0 text-(--ink-250) hover:text-(--ink-50) disabled:cursor-not-allowed disabled:opacity-40 data-[state=on]:bg-popover",
                checked ? "text-(--ink-50) shadow-sm" : "",
              )}
            >
              <Icon strokeWidth={1.8} aria-hidden="true" className="size-4" />
            </ToggleGroupItem>
          )
        })}
      </ToggleGroup>
      <div data-slot-name="runtime-mode-preview" className="px-1">
        <p className="text-sm text-(--ink-50)">{shown.label}</p>
        <p className="line-clamp-2 min-h-8 text-xs text-(--ink-250)">
          {previewed?.reason ?? shown.description}
        </p>
      </div>
    </div>
  )
}

export interface RuntimeModeMenuProps {
  readonly provider: ProviderStatus | undefined
  readonly current: RuntimeMode
  readonly onPick: (mode: RuntimeMode) => void
  readonly open?: boolean
  readonly onOpenChange?: (open: boolean) => void
  readonly children: ReactNode
}

export function RuntimeModeMenu({
  provider,
  current,
  onPick,
  open: controlledOpen,
  onOpenChange,
  children,
}: RuntimeModeMenuProps): JSX.Element {
  const touch = useTouch()
  const [ownOpen, setOwnOpen] = useState(false)
  const [preview, setPreview] = useState<RuntimeMode>(current)
  const open = controlledOpen ?? ownOpen
  const setOpen = (next: boolean): void => {
    setOwnOpen(next)
    onOpenChange?.(next)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        setPreview(current)
      }}
    >
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        className="w-auto rounded-xl border-line-3 bg-popover p-0 shadow-[0_16px_40px_rgba(0,0,0,0.55)]"
      >
        <RuntimeModePanel
          current={current}
          preview={preview}
          supported={provider?.supportedRuntimeModes ?? []}
          providerName={provider?.displayName ?? ""}
          onPreview={setPreview}
          onPick={(mode) => {
            onPick(mode)
            if (touch) setPreview(mode)
            else setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

export interface RuntimeModeChipProps {
  readonly provider: ProviderStatus | undefined
  readonly current: RuntimeMode
  readonly onPick: (mode: RuntimeMode) => void
}

export function RuntimeModeChip({ provider, current, onPick }: RuntimeModeChipProps): JSX.Element {
  const info = runtimeModeInfo(current)
  const Icon = MODE_ICONS[current]
  return (
    <RuntimeModeMenu provider={provider} current={current} onPick={onPick}>
      <Button
        type="button"
        variant="ghost"
        title={info.description}
        aria-label={`Modo de ejecución: ${info.label}`}
        className="h-8 flex-none gap-2 rounded-[7px] px-2 text-sm font-normal text-(--ink-200) hover:bg-surface-hover phone:min-w-0 phone:flex-initial"
      >
        <Icon strokeWidth={1.8} aria-hidden="true" className="size-4 text-brand" />
        <span className="truncate">{info.label}</span>
      </Button>
    </RuntimeModeMenu>
  )
}

type OnOption = (id: string, value: ModelOptionValue["value"]) => void

function SpeedControl({
  control,
  onOption,
}: {
  readonly control: ModelControl
  readonly onOption: OnOption
}): JSX.Element {
  const segment =
    "h-8 rounded-md px-2 text-xs font-normal text-(--ink-250) data-[state=on]:bg-popover data-[state=on]:text-(--ink-50)"
  if (control.type === "boolean") {
    return (
      <ToggleGroup
        type="single"
        aria-label="Velocidad"
        value={control.value ? "fast" : "standard"}
        onValueChange={(value) => {
          if (value !== "") onOption(control.id, value === "fast")
        }}
        className="gap-1 rounded-lg bg-surface-hover p-1"
      >
        <ToggleGroupItem value="standard" className={segment}>
          Estándar
        </ToggleGroupItem>
        <ToggleGroupItem value="fast" className={cn(segment, "gap-1")}>
          <Zap strokeWidth={2} aria-hidden="true" className="size-3" />
          <span>Rápido</span>
        </ToggleGroupItem>
      </ToggleGroup>
    )
  }
  return (
    <ToggleGroup
      type="single"
      aria-label={control.label}
      value={control.value}
      onValueChange={(value) => {
        if (value !== "") onOption(control.id, value)
      }}
      className="gap-1 rounded-lg bg-surface-hover p-1"
    >
      {control.choices.map((choice) => (
        <ToggleGroupItem
          key={choice.id}
          value={choice.id}
          disabled={choice.unavailable}
          className={segment}
        >
          {choice.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

export interface PickerFooterProps {
  readonly speed: ModelControl | undefined
  readonly ultracode: Extract<ModelControl, { type: "boolean" }> | undefined
  readonly provider: ProviderStatus | undefined
  readonly runtimeMode: RuntimeMode
  readonly onOption: OnOption
  readonly onRuntimeMode: (mode: RuntimeMode) => void
  readonly permissionsOpen?: boolean
  readonly onPermissionsOpenChange?: (open: boolean) => void
}

export function PickerFooter({
  speed,
  ultracode,
  provider,
  runtimeMode,
  onOption,
  onRuntimeMode,
  permissionsOpen,
  onPermissionsOpenChange,
}: PickerFooterProps): JSX.Element {
  const info = runtimeModeInfo(runtimeMode)
  const Icon = MODE_ICONS[runtimeMode]
  return (
    <div
      data-slot-name="picker-footer"
      className="flex h-11 flex-none items-center gap-2 border-t border-line-1 px-3 phone:h-auto phone:flex-wrap phone:py-2"
    >
      {speed === undefined ? null : <SpeedControl control={speed} onOption={onOption} />}
      {ultracode === undefined ? null : (
        <div className="flex rounded-lg bg-surface-hover p-1">
          <Button
            type="button"
            variant="ghost"
            aria-pressed={ultracode.value}
            onClick={() => onOption(ultracode.id, !ultracode.value)}
            className={cn(
              "h-8 gap-1 rounded-md px-2 text-xs font-normal hover:text-(--ink-50)",
              ultracode.value
                ? "bg-popover text-(--ink-50) hover:bg-popover"
                : "text-(--ink-250) hover:bg-transparent",
            )}
          >
            <Workflow strokeWidth={2} aria-hidden="true" className="size-3" />
            {ultracode.label}
          </Button>
        </div>
      )}
      <span className="flex-1" />
      <RuntimeModeMenu
        provider={provider}
        current={runtimeMode}
        onPick={onRuntimeMode}
        {...(permissionsOpen === undefined ? {} : { open: permissionsOpen })}
        {...(onPermissionsOpenChange === undefined
          ? {}
          : { onOpenChange: onPermissionsOpenChange })}
      >
        <Button
          type="button"
          variant="ghost"
          aria-label={`Permisos: ${info.label}`}
          className="h-8 flex-none gap-1.5 rounded-md px-2 text-xs font-normal whitespace-nowrap text-(--ink-200) hover:bg-surface-hover"
        >
          <Icon strokeWidth={1.8} aria-hidden="true" className="size-3.5" />
          {info.label}
          <ChevronUp strokeWidth={2} aria-hidden="true" className="size-3" />
        </Button>
      </RuntimeModeMenu>
    </div>
  )
}
