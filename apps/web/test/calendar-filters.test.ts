import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  calendarNetworks,
  clientChoiceLabel,
  clientKey,
  clientOptions,
  periodSummary,
  readHiddenClients,
  saveHiddenClients,
  toggled,
} from "../src/calendario/calendar-filters"
import { ClientChecklistBody } from "../src/calendario/client-checklist"
import { MISSING_CLIENT, NO_CLIENT } from "../src/clients/client-choice"
import { CLIENTS } from "./clients-fixture"
import { DECEMBER, eventOf, PIECES, piece, renderCalendar } from "./lotes-fixture"

const READY = { clients: CLIENTS, status: "ready" } as const
const EVERY_ID = CLIENTS.map(({ id }) => id)

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const items = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  } as Storage
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("calendar client choice", () => {
  it("counts the pieces of each client and offers the ones without a known client", () => {
    const pieces = [
      ...PIECES,
      piece({ id: "loose", clientId: undefined }),
      piece({ id: "orphan", clientId: "gone" }),
    ]
    expect(clientOptions(pieces, READY).map(({ id, count }) => [id, count])).toEqual([
      ["gd", 2],
      ["ca", 4],
      ["mp", 1],
      [NO_CLIENT, 1],
      [MISSING_CLIENT, 1],
    ])
    expect(clientOptions([], READY)).toHaveLength(CLIENTS.length)
  })

  it("names the choice", () => {
    const options = clientOptions(PIECES, READY)
    expect(clientChoiceLabel(options, [])).toBe("Todos los clientes")
    expect(clientChoiceLabel(options, ["gd"])).toBe("2 clientes")
    expect(clientChoiceLabel(options, ["gd", "ca"])).toBe("Monte Pardo")
    expect(clientChoiceLabel(options, EVERY_ID)).toBe("Ningún cliente")
  })

  it("chooses a client created later and forgets a deleted one", () => {
    const created = { id: "new", name: "Nuevo", initials: "N", color: "#4ADE80", brandNotes: "" }
    const later = clientOptions([], { ...READY, clients: [...CLIENTS, created] })
    expect(clientChoiceLabel(later, EVERY_ID)).toBe("Nuevo")
    const left = clientOptions([], { ...READY, clients: CLIENTS.slice(1) })
    expect(clientChoiceLabel(left, ["gd"])).toBe("Todos los clientes")
    expect(clientKey("gd", { ...READY, clients: CLIENTS.slice(1) })).toBe(MISSING_CLIENT)
    expect(clientKey("gd", { clients: [], status: "loading" })).toBe("gd")
  })

  it("remembers the choice and ignores a broken one", () => {
    const storage = memoryStorage()
    expect(readHiddenClients(storage)).toEqual([])
    saveHiddenClients(storage, ["gd", NO_CLIENT])
    expect(readHiddenClients(storage)).toEqual(["gd", NO_CLIENT])
    expect(readHiddenClients(memoryStorage({ "aivora.calendar-hidden-clients": "{" }))).toEqual([])
    expect(readHiddenClients(undefined)).toEqual([])
  })

  it("marks and unmarks", () => {
    expect(toggled(["a"], "b")).toEqual(["a", "b"])
    expect(toggled(["a", "b"], "a")).toEqual(["b"])
  })
})

describe("calendar networks and summary", () => {
  it("offers LinkedIn only when a piece uses it", () => {
    expect(calendarNetworks([piece()])).toEqual(["instagram", "facebook", "tiktok"])
    expect(calendarNetworks(PIECES)).toContain("linkedin")
  })

  it("sums up the period", () => {
    const published = eventOf({ status: "published" })
    expect(periodSummary([])).toBe("Sin publicaciones")
    expect(periodSummary([published])).toBe("1 publicación")
    expect(periodSummary([published, eventOf()])).toBe("2 publicaciones · 1 borrador")
    expect(periodSummary([eventOf(), eventOf()])).toBe("2 publicaciones · 2 borradores")
  })
})

describe("ClientChecklistBody", () => {
  it("shows the search, the count, the shortcuts and each client with its state", () => {
    const html = renderToStaticMarkup(
      createElement(ClientChecklistBody, {
        options: clientOptions(PIECES, READY),
        hidden: ["gd"],
        onChange: () => undefined,
      }),
    )
    expect(html).toContain("Buscar cliente…")
    expect(html).toContain("2 de 3 seleccionados")
    expect(html).toContain(">Todos<")
    expect(html).toContain(">Ninguno<")
    expect(html.match(/<div(?=[^>]*role="option")[^>]*aria-checked="true"/g)).toHaveLength(2)
    expect(html.match(/<div(?=[^>]*role="option")[^>]*aria-checked="false"/g)).toHaveLength(1)
  })
})

describe("CalendarView with a remembered choice", () => {
  const render = (hidden: readonly string[]) => {
    vi.stubGlobal(
      "localStorage",
      memoryStorage({ "aivora.calendar-hidden-clients": JSON.stringify(hidden) }),
    )
    return renderCalendar({ initialAnchor: DECEMBER })
  }

  it("shows only the pieces of the chosen clients", () => {
    const html = render(["gd", "mp"])
    expect(html).toContain("Nuevo blend navideño")
    expect(html).not.toContain("Webinar React")
    expect(html).toContain("2 publicaciones · 1 borrador")
  })

  it("tells no client apart from no pieces and keeps the grid", () => {
    const html = render(EVERY_ID)
    expect(html).toContain("No has elegido ningún cliente.")
    expect(html).toContain("Ver todos los clientes")
    expect(html).not.toContain("Todavía no hay piezas")
    expect(html).toContain('data-slot-name="calendar-body"')
  })
})
