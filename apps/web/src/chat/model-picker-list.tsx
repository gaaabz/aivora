import { Check, Star } from "lucide-react"
import type { JSX } from "react"

import {
  ModelSelectorInput,
  ModelSelectorItem,
  ModelSelectorList,
  ModelSelectorShortcut,
} from "@/components/ai-elements/model-selector"
import { Command } from "@/components/ui/command"
import { cn } from "@/lib/utils"
import { currentPlatform, isMacPlatform } from "./dispatch-mode"
import type { ChatSelection, ModelTabId, PickerModel, PickerSection } from "./model-picker"
import { favoriteKeyFor, SHORTCUT_COUNT } from "./model-picker"
import { Logo } from "./model-picker-rail"

export interface ModelPickerListProps {
  readonly models: readonly PickerModel[]
  readonly selection: ChatSelection
  readonly tab: ModelTabId
  readonly query: string
  readonly notice: string | undefined
  readonly favorites: ReadonlySet<string>
  readonly sections?: readonly PickerSection[]
  readonly onQuery: (query: string) => void
  readonly onModel: (model: PickerModel) => void
  readonly onFavorite: (key: string) => void
}

function SectionHeader({ section }: { readonly section: PickerSection }): JSX.Element {
  return (
    <div
      data-slot-name="instance-section"
      data-instance-id={section.instanceId}
      className="flex items-center gap-2 px-2 pt-2 pb-1"
    >
      <span
        aria-hidden="true"
        className="size-2 flex-none rounded-full"
        style={{ background: section.accentColor ?? "#71717A" }}
      />
      <span
        className={cn(
          "min-w-0 truncate text-xs font-medium",
          section.deleted || section.locked ? "text-(--ink-250)" : "text-(--ink-150)",
        )}
      >
        {section.displayName}
      </span>
      {section.notice === undefined ? null : (
        <span className="min-w-0 truncate text-xs text-(--ink-250)">{section.notice}</span>
      )}
    </div>
  )
}

function InstanceBadgeChip({ model }: { readonly model: PickerModel }): JSX.Element | null {
  if (model.badgeLabel === undefined) return null
  return (
    <span
      data-slot-name="instance-badge"
      className="flex-none inline-flex h-5 items-center rounded-xs px-1 text-xs leading-none font-medium"
      style={{
        background: model.badgeColor ?? "var(--surface-hover)",
        color: model.badgeTextColor ?? "var(--ink-200)",
      }}
    >
      {model.badgeLabel}
    </span>
  )
}

interface StopEvent {
  readonly stopPropagation: () => void
  readonly preventDefault: () => void
}

export function starEventHandlers(toggle: () => void): {
  readonly onClick: (event: StopEvent) => void
  readonly onPointerDown: (event: StopEvent) => void
} {
  const swallow = (event: StopEvent): void => {
    event.stopPropagation()
    event.preventDefault()
  }
  return {
    onPointerDown: swallow,
    onClick: (event) => {
      swallow(event)
      toggle()
    },
  }
}

function StarButton({
  favorite,
  hoverOnly,
  onToggle,
}: {
  readonly favorite: boolean
  readonly hoverOnly: boolean
  readonly onToggle: () => void
}): JSX.Element {
  const label = favorite ? "Quitar de favoritos" : "Marcar como favorito"
  const visible = favorite && !hoverOnly
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      aria-pressed={favorite}
      title={label}
      {...starEventHandlers(onToggle)}
      className={cn(
        "touch-target flex size-8 flex-none items-center justify-center rounded-[5px] outline-none hover:bg-surface-selected focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring",
        visible
          ? "opacity-100"
          : "opacity-0 group-hover/row:opacity-100 group-data-[selected=true]/row:opacity-100 touch:opacity-100",
        favorite ? "text-warning" : "text-(--ink-250)",
      )}
    >
      <Star
        strokeWidth={1.8}
        aria-hidden="true"
        fill={favorite ? "currentColor" : "none"}
        className="size-3"
      />
    </button>
  )
}

function emptyText(tab: ModelTabId, query: string): string {
  return tab === "fav" && query.trim() === "" ? "Aún no hay favoritos" : "No se encontraron modelos"
}

export function ModelPickerList({
  models,
  selection,
  tab,
  query,
  notice,
  favorites,
  sections,
  onQuery,
  onModel,
  onFavorite,
}: ModelPickerListProps): JSX.Element {
  const shortcutPrefix = isMacPlatform(currentPlatform()) ? "⌘" : "Ctrl+"
  const searching = query.trim() !== ""
  const shownNotice = searching ? undefined : notice
  const grouped = sections !== undefined && sections.length > 0
  const orphanRows = grouped
    ? models.filter((model) => !sections.some((section) => section.instanceId === model.instanceId))
    : []
  const renderRow = (model: PickerModel, index: number): JSX.Element => {
    const selectedInstance = selection.instanceId ?? selection.providerId
    const selected =
      model.provider === selection.providerId &&
      model.instanceId === selectedInstance &&
      model.slug === selection.model
    const disabled = model.disabled === true
    const locked = model.locked === true
    const rowKey = favoriteKeyFor(model.instanceId, model.slug)
    return (
      <div key={rowKey} className="contents">
        <ModelSelectorItem
          value={rowKey}
          disabled={disabled && !locked}
          aria-disabled={locked || undefined}
          title={locked ? model.lockedReason : undefined}
          onSelect={() => onModel(model)}
          className={cn(
            "group/row mb-0.5 h-8 gap-2 rounded-sm py-0 pr-2 pl-2 data-[selected=true]:bg-surface-hover data-[selected=true]:text-foreground data-[disabled=true]:opacity-50",
            locked ? "opacity-50" : "",
          )}
        >
          <Logo provider={model.provider} size={16} />
          <span className="min-w-0 truncate text-sm leading-snug font-normal text-(--ink-50)">
            {model.shortName ?? model.name}
          </span>
          <InstanceBadgeChip model={model} />
          {(model.labels ?? []).map((label) => (
            <span
              key={label}
              className="flex-none inline-flex h-5 items-center rounded-xs bg-surface-hover px-1 text-xs leading-none font-medium text-(--ink-200)"
            >
              {label}
            </span>
          ))}
          {selected ? (
            <Check
              strokeWidth={2.2}
              aria-hidden="true"
              className="size-3.5 flex-none text-(--ink-150)"
            />
          ) : null}
          <span className="flex-1" />
          {locked && model.lockedReason !== undefined ? (
            <span className="min-w-0 truncate text-xs text-(--ink-250)">{model.lockedReason}</span>
          ) : model.requiresLabel === undefined ? null : (
            <span className="min-w-0 truncate text-xs text-(--ink-250)">{model.requiresLabel}</span>
          )}
          {disabled ? null : (
            <StarButton
              favorite={favorites.has(rowKey)}
              hoverOnly={tab === "fav" && !searching}
              onToggle={() => onFavorite(rowKey)}
            />
          )}
          {disabled || index >= SHORTCUT_COUNT ? null : (
            <ModelSelectorShortcut className="ml-0 inline-flex touch:hidden h-5 min-w-5 flex-none items-center justify-center rounded-xs bg-surface-hover px-1 text-xs font-medium tracking-normal text-(--ink-200)">
              {`${shortcutPrefix}${String(index + 1)}`}
            </ModelSelectorShortcut>
          )}
        </ModelSelectorItem>
      </div>
    )
  }
  return (
    <Command
      shouldFilter={false}
      data-slot-name="model-list"
      className="min-w-79 max-w-110 flex-1 max-sm:min-w-0 rounded-none bg-transparent **:data-[slot=command-input-wrapper]:mx-3 **:data-[slot=command-input-wrapper]:h-10 **:data-[slot=command-input-wrapper]:border-line-2 **:data-[slot=command-input-wrapper]:gap-1 **:data-[slot=command-input-wrapper]:px-0 **:data-[slot=command-input-wrapper]:text-(--ink-250)"
    >
      <ModelSelectorInput
        value={query}
        onValueChange={onQuery}
        placeholder="Buscar modelos…"
        className="h-8 py-0 text-sm text-(--ink-50)"
      />
      <ModelSelectorList className="max-h-none flex-1 px-2 py-1 [mask-image:linear-gradient(to_bottom,transparent,black_8px,black_calc(100%-8px),transparent)]">
        {grouped
          ? [
              ...sections.flatMap((section) => [
                <SectionHeader key={`header:${section.instanceId}`} section={section} />,
                ...models
                  .filter((model) => model.instanceId === section.instanceId)
                  .map((model) => renderRow(model, models.indexOf(model))),
              ]),
              ...orphanRows.map((model) => renderRow(model, models.indexOf(model))),
            ]
          : models.map((model, index) => renderRow(model, index))}
        {models.length === 0 && shownNotice === undefined && !grouped ? (
          <p className="px-2 py-6 text-center text-sm text-(--ink-250)">{emptyText(tab, query)}</p>
        ) : null}
      </ModelSelectorList>
      {shownNotice === undefined ? null : (
        <div
          data-slot-name="provider-notice"
          className="mx-3 mb-2 rounded-lg border border-line-2 px-3 py-2 text-xs text-(--ink-200)"
        >
          <p className="line-clamp-3">{shownNotice}</p>
        </div>
      )}
    </Command>
  )
}
