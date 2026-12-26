import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it } from "vitest"

import { AppearancePane } from "../src/ajustes/panes/appearance-pane"
import { GeneralPane } from "../src/ajustes/panes/general-pane"
import { KeysPane } from "../src/ajustes/panes/keys-pane"
import { NotificationsSection } from "../src/ajustes/panes/notifications-pane"
import {
  applyAppearance,
  createPreferencesStore,
  DEFAULT_PREFERENCES,
  PREFERENCES_KEY,
  parsePreferences,
  preferences,
} from "../src/ajustes/preferences"
import { shortcutGroups } from "../src/ajustes/shortcuts"

function fakeStorage(initial: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    },
  } as Storage
}

afterEach(() => preferences.set(DEFAULT_PREFERENCES))

describe("preferences", () => {
  it("remembers every change after reopening", () => {
    const storage = fakeStorage()
    const store = createPreferencesStore(storage)
    let calls = 0
    store.subscribe(() => {
      calls += 1
    })
    store.set({ accent: "#3B9EE8", density: "compact", confirmDelete: false })
    expect(calls).toBe(1)
    expect(createPreferencesStore(storage).get()).toEqual({
      ...DEFAULT_PREFERENCES,
      accent: "#3B9EE8",
      density: "compact",
      confirmDelete: false,
    })
  })

  it("keeps the good values and drops the damaged ones", () => {
    expect(parsePreferences("{not json")).toEqual(DEFAULT_PREFERENCES)
    expect(parsePreferences("null")).toEqual(DEFAULT_PREFERENCES)
    expect(
      parsePreferences(
        JSON.stringify({ accent: "red", confirmDelete: "no", clientOrder: "name", toString: true }),
      ),
    ).toEqual({ ...DEFAULT_PREFERENCES, clientOrder: "name" })
  })

  it("keeps working when the storage fails", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked")
      },
      setItem: () => {
        throw new Error("full")
      },
    } as unknown as Storage
    const store = createPreferencesStore(broken)
    store.set({ density: "wide" })
    expect(store.get().density).toBe("wide")
  })

  it("picks up a change made in another window", () => {
    const storage = fakeStorage()
    const store = createPreferencesStore(storage)
    storage.setItem(PREFERENCES_KEY, JSON.stringify({ chatWidth: "wide" }))
    store.reload()
    expect(store.get().chatWidth).toBe("wide")
  })

  it("applies accent, density and chat width to the root element", () => {
    const props = new Map<string, string>()
    const target = {
      style: { setProperty: (name: string, value: string) => void props.set(name, value) },
      dataset: {} as Record<string, string | undefined>,
    }
    applyAppearance({ ...DEFAULT_PREFERENCES, accent: "#8B7CF6", chatWidth: "narrow" }, target)
    expect(props.get("--brand")).toBe("#8B7CF6")
    expect(target.dataset).toEqual({ density: "medium", chatWidth: "narrow" })
  })
})

describe("settings panes", () => {
  it("shows the stored values in General", () => {
    const html = renderToStaticMarkup(createElement(GeneralPane))
    expect(html).toContain("Solo sonido")
    expect(html).toContain("Último mensaje")
    expect(html.match(/role="switch"/g)).toHaveLength(5)
    expect(html.match(/aria-checked="true"/g)).toHaveLength(4)
  })

  it("uses the same notification setting in General and Notificaciones", () => {
    preferences.set({ notifications: "both" })
    for (const pane of [GeneralPane, NotificationsSection]) {
      expect(renderToStaticMarkup(createElement(pane))).toContain("Aviso y sonido")
    }
  })

  it("offers only the dark mode", () => {
    const html = renderToStaticMarkup(createElement(AppearancePane))
    expect(html).toContain("Oscuro")
    expect(html).not.toContain("Claro")
    expect(html).not.toContain("Sistema")
  })

  it("lists the shortcuts with the keys the app listens to", () => {
    const keys = shortcutGroups("Win32").flatMap(({ shortcuts }) =>
      shortcuts.map((shortcut) => shortcut.keys.join("+")),
    )
    expect(keys).toEqual(
      expect.arrayContaining(["Ctrl+K", "Ctrl+Mayús+M", "Ctrl+Mayús+E", "Ctrl+Mayús+A"]),
    )
    expect(renderToStaticMarkup(createElement(KeysPane))).toContain("Elegir modelo")
  })
})
