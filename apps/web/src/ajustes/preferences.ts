import { useSyncExternalStore } from "react"

import { browserStorage } from "@/chat/model-picker"

export type NotificationMode = "both" | "system" | "sound" | "off"
export type ClientOrder = "recent" | "name"
export type Density = "compact" | "medium" | "wide"
export type ChatWidth = "narrow" | "comfortable" | "wide"

export interface Preferences {
  readonly notifications: NotificationMode
  readonly inAppNotices: boolean
  readonly groupByClient: boolean
  readonly clientOrder: ClientOrder
  readonly workingSection: boolean
  readonly confirmArchive: boolean
  readonly confirmDelete: boolean
  readonly accent: string
  readonly density: Density
  readonly chatWidth: ChatWidth
}

export interface Accent {
  readonly name: string
  readonly color: string
}

export const ACCENTS: readonly Accent[] = [
  { name: "Ámbar Aivora", color: "#F2703A" },
  { name: "Océano", color: "#3B9EE8" },
  { name: "Bosque", color: "#3FB27F" },
  { name: "Iris", color: "#8B7CF6" },
]

export const DEFAULT_PREFERENCES: Preferences = {
  notifications: "sound",
  inAppNotices: true,
  groupByClient: true,
  clientOrder: "recent",
  workingSection: true,
  confirmArchive: false,
  confirmDelete: true,
  accent: "#F2703A",
  density: "medium",
  chatWidth: "comfortable",
}

const ALLOWED: { readonly [K in keyof Preferences]: readonly Preferences[K][] } = {
  notifications: ["both", "system", "sound", "off"],
  inAppNotices: [true, false],
  groupByClient: [true, false],
  clientOrder: ["recent", "name"],
  workingSection: [true, false],
  confirmArchive: [true, false],
  confirmDelete: [true, false],
  accent: ACCENTS.map(({ color }) => color),
  density: ["compact", "medium", "wide"],
  chatWidth: ["narrow", "comfortable", "wide"],
}

export const PREFERENCES_KEY = "aivora.preferences"

export function parsePreferences(raw: string | null | undefined): Preferences {
  let stored: unknown
  try {
    stored = JSON.parse(raw ?? "{}")
  } catch {
    return DEFAULT_PREFERENCES
  }
  if (typeof stored !== "object" || stored === null) return DEFAULT_PREFERENCES
  const valid = Object.entries(stored).filter(
    ([key, value]) =>
      Object.hasOwn(ALLOWED, key) &&
      (ALLOWED[key as keyof Preferences] as readonly unknown[]).includes(value),
  )
  return { ...DEFAULT_PREFERENCES, ...Object.fromEntries(valid) }
}

export interface AppearanceTarget {
  readonly style: { setProperty(name: string, value: string): void }
  readonly dataset: Record<string, string | undefined>
}

export function applyAppearance(
  { accent, density, chatWidth }: Preferences,
  target: AppearanceTarget,
): void {
  target.style.setProperty("--brand", accent)
  target.dataset.density = density
  target.dataset.chatWidth = chatWidth
}

export interface PreferencesStore {
  readonly get: () => Preferences
  readonly set: (change: Partial<Preferences>) => void
  readonly reload: () => void
  readonly subscribe: (listener: () => void) => () => void
}

export function createPreferencesStore(storage: Storage | undefined): PreferencesStore {
  const read = (): Preferences => {
    try {
      return parsePreferences(storage?.getItem(PREFERENCES_KEY))
    } catch {
      return DEFAULT_PREFERENCES
    }
  }
  const listeners = new Set<() => void>()
  let current = read()
  const commit = (next: Preferences): void => {
    current = next
    for (const listener of listeners) listener()
  }
  return {
    get: () => current,
    set: (change) => {
      const next = { ...current, ...change }
      try {
        storage?.setItem(PREFERENCES_KEY, JSON.stringify(next))
      } catch {}
      commit(next)
    },
    reload: () => commit(read()),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export const preferences: PreferencesStore = createPreferencesStore(browserStorage())

export function startPreferences(): void {
  const apply = (): void => applyAppearance(preferences.get(), document.documentElement)
  apply()
  preferences.subscribe(apply)
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === PREFERENCES_KEY) preferences.reload()
  })
}

export function usePreferences(): Preferences {
  return useSyncExternalStore(preferences.subscribe, preferences.get, preferences.get)
}
