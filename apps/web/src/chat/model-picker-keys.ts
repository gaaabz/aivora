import type { ProviderId } from "@aivora/contracts"
import type { KeyboardEvent as ReactKeyboardEvent } from "react"
import { useEffect } from "react"

import type { ModelTabId, PickerModel, PickerTab } from "./model-picker"

export const SHORTCUT_COUNT = 9

export type PickerKeyAction =
  | { readonly kind: "model"; readonly provider: ProviderId; readonly slug: string }
  | { readonly kind: "provider"; readonly direction: 1 | -1 }
  | { readonly kind: "close" }

export interface PickerKeyEvent {
  readonly key: string
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly shiftKey: boolean
  readonly repeat: boolean
}

export function pickerKeyAction(
  event: PickerKeyEvent,
  visible: readonly PickerModel[],
): PickerKeyAction | null {
  if (event.repeat) return null
  if (event.key === "Escape") return { kind: "close" }
  if (!event.ctrlKey && !event.metaKey) return null
  if (event.shiftKey) {
    if (event.key === "ArrowDown") return { kind: "provider", direction: 1 }
    if (event.key === "ArrowUp") return { kind: "provider", direction: -1 }
    return null
  }
  if (!/^[1-9]$/.test(event.key)) return null
  const position = Number(event.key)
  if (position > SHORTCUT_COUNT) return null
  const model = visible[position - 1]
  return model === undefined ? null : { kind: "model", provider: model.provider, slug: model.slug }
}

export type GlobalPickerKey = "toggle" | "effort" | "permissions"

const GLOBAL_KEYS: Readonly<Record<string, GlobalPickerKey>> = {
  m: "toggle",
  e: "effort",
  a: "permissions",
}

export function globalPickerKey(event: PickerKeyEvent): GlobalPickerKey | null {
  if (event.repeat || !event.shiftKey || (!event.ctrlKey && !event.metaKey)) return null
  return GLOBAL_KEYS[event.key.toLowerCase()] ?? null
}

export interface SearchKeyEvent {
  readonly key: string
  readonly shiftKey: boolean
  readonly value: string
  readonly selectionStart: number | null
  readonly selectionEnd: number | null
}

export function searchKeyAction(event: SearchKeyEvent): "rail" | "effort" | null {
  if (event.key === "Tab") return event.shiftKey ? "rail" : null
  if (event.shiftKey) return null
  if (event.key === "ArrowLeft") return event.value === "" ? "rail" : null
  if (event.key !== "ArrowRight") return null
  const end = event.value.length
  return event.selectionStart === end && event.selectionEnd === end ? "effort" : null
}

export function nextProvider(
  tabs: readonly PickerTab[],
  current: ModelTabId,
  direction: 1 | -1,
): ModelTabId {
  const start = tabs.findIndex((tab) => tab.id === current)
  for (let step = 1; step <= tabs.length; step += 1) {
    const index = (((start + direction * step) % tabs.length) + tabs.length) % tabs.length
    const candidate = tabs[index]
    if (candidate !== undefined && !candidate.disabled) return candidate.id
  }
  return current
}

export function focusEffort(root: HTMLElement | null): void {
  requestAnimationFrame(() => {
    const column = root?.querySelector('[data-slot-name="effort-column"]')
    const row =
      column?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ??
      column?.querySelector<HTMLElement>("[data-effort-row]")
    row?.focus()
  })
}

export function focusSearch(root: HTMLElement | null): void {
  root?.querySelector<HTMLElement>("[cmdk-input]")?.focus()
}

export function focusRail(root: HTMLElement | null): boolean {
  const tab = root?.querySelector<HTMLElement>(
    '[data-slot-name="model-picker-rail"] [role="tab"][aria-selected="true"]',
  )
  tab?.focus()
  return tab !== null && tab !== undefined
}

export function highlightedValue(root: HTMLElement | null): string | undefined {
  const item = root?.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')
  return item?.getAttribute("data-value") ?? undefined
}

export interface PickerWindowKeys {
  readonly open: boolean
  readonly visible: readonly PickerModel[]
  readonly onModel: (model: PickerModel) => void
  readonly onProvider: (direction: 1 | -1) => void
  readonly onGlobal: (key: GlobalPickerKey) => void
}

export function usePickerWindowKeys(keys: PickerWindowKeys): void {
  useEffect(() => {
    const listener = (event: KeyboardEvent): void => {
      if (event.isComposing || event.repeat) return
      const global = globalPickerKey(event)
      if (global !== null) {
        event.preventDefault()
        event.stopPropagation()
        keys.onGlobal(global)
        return
      }
      if (!keys.open) return
      const action = pickerKeyAction(event, keys.visible)
      if (action === null || action.kind === "close") return
      event.preventDefault()
      event.stopPropagation()
      if (action.kind === "provider") {
        keys.onProvider(action.direction)
        return
      }
      const model = keys.visible.find(
        (item) => item.provider === action.provider && item.slug === action.slug,
      )
      if (model !== undefined) keys.onModel(model)
    }
    window.addEventListener("keydown", listener, true)
    return () => window.removeEventListener("keydown", listener, true)
  })
}

export function navigateWithArrows(
  event: ReactKeyboardEvent<HTMLElement>,
  root: HTMLElement | null,
  onPickHighlighted: (value: string | undefined) => void,
): void {
  if (event.nativeEvent.isComposing || !(event.target instanceof HTMLElement)) return
  const target = event.target
  if (target instanceof HTMLInputElement && target.matches("[cmdk-input]")) {
    const action = searchKeyAction({
      key: event.key,
      shiftKey: event.shiftKey,
      value: target.value,
      selectionStart: target.selectionStart,
      selectionEnd: target.selectionEnd,
    })
    if (action === "rail") {
      if (focusRail(root)) event.preventDefault()
    } else if (action === "effort") {
      event.preventDefault()
      onPickHighlighted(highlightedValue(root))
    }
    return
  }
  const plain = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
  if (!plain) return
  if (event.key === "ArrowRight" && target.closest('[data-slot-name="model-picker-rail"]')) {
    event.preventDefault()
    focusSearch(root)
  } else if (event.key === "ArrowLeft" && target.closest('[data-slot-name="effort-column"]')) {
    event.preventDefault()
    focusSearch(root)
  }
}
