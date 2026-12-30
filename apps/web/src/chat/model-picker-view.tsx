import type { ModelOptionValue, ProviderStatus, RuntimeMode } from "@aivora/contracts"
import { TriangleAlertIcon, Workflow, Zap } from "lucide-react"
import type { ComponentProps, JSX } from "react"
import { useRef, useState, useSyncExternalStore } from "react"

import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { TooltipProvider } from "@/components/ui/tooltip"
import { useTouch } from "@/lib/use-media"
import { cn } from "@/lib/utils"
import { modelFavoritesStore } from "./model-favorites"
import { groupControls, modelControls, triggerParts } from "./model-options"
import {
  type ChatSelection,
  favoriteKeyFor,
  findProviderModel,
  type InstanceBadge,
  initialTab,
  instanceBadge,
  type ModelTabId,
  modelShortName,
  NO_PROVIDER_MESSAGE,
  nextProvider,
  type PickerModel,
  PROVIDER_SWITCH_WARNING,
  PROVIDERS_LOADING_MESSAGE,
  type ProviderSwitchWarning,
  pickerSections,
  pickerTabs,
  type ThreadLock,
  visibleModels,
} from "./model-picker"
import { EffortColumn } from "./model-picker-effort"
import { PickerFooter } from "./model-picker-footer"
import {
  focusEffort,
  focusSearch,
  type GlobalPickerKey,
  navigateWithArrows,
  usePickerWindowKeys,
} from "./model-picker-keys"
import { ModelPickerList } from "./model-picker-list"
import { Logo, ModelPickerRail } from "./model-picker-rail"

export interface ModelPickerPanelProps {
  readonly providers: readonly ProviderStatus[]
  readonly selection: ChatSelection
  readonly lock: ThreadLock | null
  readonly tab: ModelTabId
  readonly query: string
  readonly onTab: (tab: ModelTabId) => void
  readonly onQuery: (query: string) => void
  readonly onModel: (model: PickerModel) => void
  readonly onOption: (id: string, value: ModelOptionValue["value"]) => void
  readonly onRuntimeMode?: (mode: RuntimeMode) => void
  readonly favorites?: ReadonlySet<string>
  readonly onFavorite?: (key: string) => void
  readonly permissionsOpen?: boolean
  readonly onPermissionsOpenChange?: (open: boolean) => void
  readonly onBlockedModel?: (model: PickerModel) => void
  readonly switchWarning?: ProviderSwitchWarning | null
}

const NO_FAVORITES: ReadonlySet<string> = new Set()

export function ModelPickerPanel({
  providers,
  selection,
  lock,
  tab,
  query,
  onTab,
  onQuery,
  onModel,
  onOption,
  onRuntimeMode = () => undefined,
  favorites = NO_FAVORITES,
  onFavorite = () => undefined,
  permissionsOpen,
  onPermissionsOpenChange,
  onBlockedModel,
  switchWarning,
}: ModelPickerPanelProps): JSX.Element {
  const tabs = pickerTabs(providers, lock)
  const models = visibleModels(providers, tab, query, lock, favorites, selection)
  const found = findProviderModel(providers, selection)
  const groups = groupControls(
    found === undefined ? [] : modelControls(found.model, selection.options),
  )
  const wanted = selection.instanceId ?? selection.providerId
  const provider = providers.find((entry) => entry.instanceId === wanted)
  const searching = query.trim() !== ""
  const sections =
    searching || tab === "fav" ? undefined : pickerSections(providers, tab, lock, selection)

  return (
    <TooltipProvider>
      <div
        data-slot-name="model-picker"
        className="flex h-[346px] max-w-full flex-col overflow-hidden text-sm max-sm:h-auto max-sm:max-h-[80vh]"
      >
        <div className="flex min-h-0 flex-1 max-sm:flex-col">
          <div className="flex min-h-0 flex-1">
            {searching ? null : <ModelPickerRail tabs={tabs} tab={tab} onTab={onTab} />}
            <ModelPickerList
              models={models}
              selection={selection}
              tab={tab}
              query={query}
              notice={tabs.find((item) => item.id === tab)?.notice}
              favorites={favorites}
              sections={sections}
              onQuery={onQuery}
              onModel={(model) => {
                if (model.locked === true) onBlockedModel?.(model)
                else if (model.disabled !== true) onModel(model)
              }}
              onFavorite={onFavorite}
            />
          </div>
          <EffortColumn
            modelName={found === undefined ? undefined : modelShortName(found.model)}
            effort={groups.effort}
            others={groups.others}
            onOption={onOption}
          />
        </div>
        {switchWarning === undefined || switchWarning === null ? null : (
          <div
            role="alert"
            data-slot-name="provider-switch-warning"
            className="mx-3 mb-2 flex items-start gap-2 rounded-lg border border-warning/40 px-3 py-2 text-sm text-warning"
          >
            <TriangleAlertIcon
              aria-hidden="true"
              strokeWidth={1.8}
              className="mt-0.5 size-4 flex-none"
            />
            <div className="min-w-0">
              <p className="font-medium">{switchWarning.title}</p>
              <p>{switchWarning.description}</p>
            </div>
          </div>
        )}
        <PickerFooter
          speed={groups.speed}
          ultracode={groups.ultracode}
          provider={provider}
          runtimeMode={selection.runtimeMode}
          onOption={onOption}
          onRuntimeMode={onRuntimeMode}
          {...(permissionsOpen === undefined ? {} : { permissionsOpen })}
          {...(onPermissionsOpenChange === undefined ? {} : { onPermissionsOpenChange })}
        />
      </div>
    </TooltipProvider>
  )
}

export interface ModelTriggerProps extends ComponentProps<typeof Button> {
  readonly providers: readonly ProviderStatus[]
  readonly selection: ChatSelection
  readonly open: boolean
}

export function ModelTrigger({
  providers,
  selection,
  open,
  className,
  ...props
}: ModelTriggerProps): JSX.Element {
  const found = findProviderModel(providers, selection)
  const parts = found === undefined ? undefined : triggerParts(found.model, selection.options)
  const name = found === undefined ? selection.model : modelShortName(found.model)
  const badge: InstanceBadge | undefined =
    found === undefined
      ? selection.instanceId !== undefined && selection.instanceId !== selection.providerId
        ? { label: `${selection.instanceId} (eliminada)` }
        : undefined
      : instanceBadge(found.provider, providers)
  const detail = parts === undefined ? "No disponible" : parts.effort
  const base = badge === undefined ? name : `${name} (${badge.label})`
  const label = detail === undefined ? base : `${base}, ${detail}`
  return (
    <Button
      type="button"
      variant="ghost"
      title={label}
      aria-label={label}
      data-slot-name="model-picker-open"
      className={cn(
        "h-8 min-w-0 flex-none gap-1.5 rounded-lg px-2 text-sm font-normal text-(--ink-200) phone:flex-initial hover:bg-surface-selected",
        open ? "bg-surface-selected" : "bg-transparent",
        className,
      )}
      {...props}
    >
      <Logo provider={selection.providerId} size={16} />
      <span className="max-w-56 min-w-0 truncate font-medium text-(--ink-150)">{name}</span>
      {badge === undefined ? null : (
        <span
          data-slot-name="instance-badge"
          className="flex-none inline-flex h-5 items-center rounded-xs px-1 text-xs leading-none font-medium"
          style={{
            background: badge.color ?? "var(--surface-selected)",
            color: badge.textColor ?? "var(--ink-200)",
          }}
        >
          {badge.label}
        </span>
      )}
      {detail === undefined ? null : (
        <span className="min-w-0 truncate text-(--ink-250)">{detail}</span>
      )}
      {parts?.fast === true ? (
        <Zap strokeWidth={2} aria-hidden="true" className="size-3 text-(--ink-250)" />
      ) : null}
      {parts?.ultracode === true ? (
        <Workflow strokeWidth={2} aria-hidden="true" className="size-3 text-(--ink-250)" />
      ) : null}
      {parts?.contextWindow === undefined ? null : (
        <span className="text-(--ink-250)">{parts.contextWindow}</span>
      )}
    </Button>
  )
}

export function ModelPickerEmpty({ loading = false }: { loading?: boolean }): JSX.Element {
  const message = loading ? PROVIDERS_LOADING_MESSAGE : NO_PROVIDER_MESSAGE
  return (
    <Button
      type="button"
      variant="ghost"
      title={message}
      aria-label={message}
      data-slot-name="model-picker-trigger"
      disabled
      className="h-8 min-w-0 flex-none gap-1.5 rounded-lg px-2 text-sm font-normal text-(--ink-200)"
    >
      <span className="max-w-56 truncate font-medium text-(--ink-150)">
        {loading ? "Comprobando…" : "No disponible"}
      </span>
    </Button>
  )
}

export interface ModelPickerProps {
  readonly providers: readonly ProviderStatus[]
  readonly selection: ChatSelection
  readonly lock: ThreadLock | null
  readonly onModel: (model: PickerModel) => void
  readonly onOption: (id: string, value: ModelOptionValue["value"]) => void
  readonly onRuntimeMode: (mode: RuntimeMode) => void
  readonly onBlockedModel?: (model: PickerModel) => void
}

type OpenIntent = "default" | "effort" | "permissions"

export function ModelPicker({
  providers,
  selection,
  lock,
  onModel,
  onOption,
  onRuntimeMode,
  onBlockedModel,
}: ModelPickerProps): JSX.Element {
  const favorites = useSyncExternalStore(
    modelFavoritesStore.subscribe,
    modelFavoritesStore.getSnapshot,
    modelFavoritesStore.getSnapshot,
  )
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<ModelTabId>(selection.providerId)
  const [query, setQuery] = useState("")
  const [permissionsOpen, setPermissionsOpen] = useState(false)
  const [announcement, setAnnouncement] = useState("")
  const [switchWarning, setSwitchWarning] = useState<ProviderSwitchWarning | null>(null)
  const touch = useTouch()
  const content = useRef<HTMLDivElement>(null)
  const intent = useRef<OpenIntent>("default")
  const tabs = pickerTabs(providers, lock)
  const visible = visibleModels(providers, tab, query, lock, favorites, selection)

  const openPicker = (next: OpenIntent): void => {
    intent.current = next
    setTab(initialTab(providers, selection.providerId, lock, favorites, selection))
    setQuery("")
    setPermissionsOpen(false)
    setSwitchWarning(null)
    setOpen(true)
  }

  const blockPick = (model: PickerModel): void => {
    setSwitchWarning(PROVIDER_SWITCH_WARNING)
    setAnnouncement(PROVIDER_SWITCH_WARNING.description)
    onBlockedModel?.(model)
  }

  const closePicker = (): void => {
    setOpen(false)
    setPermissionsOpen(false)
  }

  const pick = (model: PickerModel): void => {
    setSwitchWarning(null)
    onModel(model)
    focusEffort(content.current)
  }

  const onGlobal = (key: GlobalPickerKey): void => {
    if (key === "toggle") {
      if (open) closePicker()
      else openPicker("default")
    } else if (!open) {
      openPicker(key)
    } else if (key === "effort") {
      focusEffort(content.current)
    } else {
      setPermissionsOpen(true)
    }
  }

  usePickerWindowKeys({
    open,
    visible,
    onModel: (model: PickerModel) => {
      if (model.locked === true) {
        blockPick(model)
        return
      }
      if (model.disabled === true) return
      setAnnouncement(`Modelo: ${model.name}`)
      pick(model)
    },
    onProvider: (direction) => {
      const next = nextProvider(tabs, tab, direction)
      setTab(next)
      setQuery("")
      setAnnouncement(tabs.find((item) => item.id === next)?.label ?? "")
    },
    onGlobal,
  })

  const pickHighlighted = (value: string | undefined): void => {
    const model = visible.find(
      (item) => favoriteKeyFor(item.instanceId, item.slug).toLowerCase() === value?.toLowerCase(),
    )
    const currentInstance = selection.instanceId ?? selection.providerId
    const current =
      model?.provider === selection.providerId &&
      model.instanceId === currentInstance &&
      model.slug === selection.model
    if (model?.locked === true) blockPick(model)
    else if (model === undefined || current || model.disabled === true) focusEffort(content.current)
    else pick(model)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) openPicker("default")
        else closePicker()
      }}
    >
      <PopoverTrigger asChild>
        <ModelTrigger providers={providers} selection={selection} open={open} />
      </PopoverTrigger>
      <PopoverContent
        ref={content}
        side="top"
        align="end"
        sideOffset={8}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          const mode = intent.current
          intent.current = "default"
          if (mode === "effort") focusEffort(content.current)
          else if (mode === "permissions") setPermissionsOpen(true)
          else if (touch) content.current?.focus()
          else focusSearch(content.current)
        }}
        onKeyDown={(event) => navigateWithArrows(event, content.current, pickHighlighted)}
        className="w-auto max-w-[calc(100vw-2rem)] overflow-hidden rounded-[14px] border-line-3 bg-popover p-0 shadow-[0_20px_60px_rgba(0,0,0,0.55)]"
      >
        <p role="status" aria-live="polite" className="sr-only">
          {announcement}
        </p>
        <ModelPickerPanel
          providers={providers}
          selection={selection}
          lock={lock}
          tab={tab}
          query={query}
          onTab={(next) => {
            setTab(next)
            setQuery("")
          }}
          onQuery={setQuery}
          onModel={pick}
          onOption={onOption}
          onRuntimeMode={onRuntimeMode}
          favorites={favorites}
          onFavorite={modelFavoritesStore.toggle}
          permissionsOpen={permissionsOpen}
          onPermissionsOpenChange={setPermissionsOpen}
          onBlockedModel={blockPick}
          switchWarning={switchWarning}
        />
      </PopoverContent>
    </Popover>
  )
}
