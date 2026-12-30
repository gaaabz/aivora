import type { MemoryLesson, MemoryStatus } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import {
  afterChange,
  askEntries,
  ClientMemoryView,
  type ClientMemoryViewProps,
  firstView,
} from "../src/memory/client-memory"
import { askMemory, NO_MEMORY_BRIDGE_MESSAGE, readMemoryBridge } from "../src/memory/memory-status"
import { asksForMemory, MemoryWelcomeView } from "../src/memory/memory-welcome"
import { MemoryPaneView } from "../src/settings/panes/memory-pane"

const ABSENT: MemoryStatus = { state: "absent", checking: false, downloadBytes: 8_944_714 }
const READY: MemoryStatus = { ...ABSENT, state: "ready", version: "3.8.0" }

const props = (status: MemoryStatus) => ({ status, error: undefined, onChange: () => undefined })
const pane = (status: MemoryStatus) =>
  renderToStaticMarkup(createElement(MemoryPaneView, props(status)))
const welcome = (status: MemoryStatus) =>
  renderToStaticMarkup(createElement(MemoryWelcomeView, props(status)))

describe("the first question about the memory", () => {
  it("appears only while nothing was decided or its installation runs", () => {
    expect(asksForMemory(ABSENT)).toBe(true)
    expect(asksForMemory({ ...ABSENT, state: "working", task: "install" })).toBe(true)
    expect(asksForMemory({ ...ABSENT, state: "working", task: "start" })).toBe(false)
    expect(asksForMemory({ ...ABSENT, checking: true })).toBe(false)
    for (const state of ["declined", "ready", "stopped", "unsupported"] as const) {
      expect(asksForMemory({ ...ABSENT, state })).toBe(false)
    }
  })

  it("asks once, shows the progress and explains a failure", () => {
    expect(welcome(ABSENT)).toContain("Descargar Engram (9 MB)")
    expect(welcome(ABSENT)).toContain(
      "Se descargan 9 MB desde la página oficial de Engram en GitHub",
    )
    const working = welcome({ ...ABSENT, state: "working", task: "install", percent: 40 })
    expect(working).toContain("40 %")
    expect(working).toContain("Ahora no")
    expect(working).not.toContain("Descargar Engram")
    const failed = welcome({ ...ABSENT, error: "Sin conexión." })
    expect(failed).toContain("Sin conexión.")
    expect(failed).toContain("Descargar Engram")
  })

  it("says which Engram it uses and that its memory is separate", () => {
    const own = welcome({ ...ABSENT, engram: { version: "3.8.0", usable: true } })
    expect(own).toContain("Ya tienes Engram 3.8.0: Aivora usará ese y no descarga nada")
    expect(own).toContain("Usar mi Engram")
    expect(own).not.toContain("MB")
    const old = welcome({ ...ABSENT, engram: { version: "2.0.0", usable: false } })
    expect(old).toContain("Ya tienes Engram 2.0.0, pero Aivora no puede usarlo")
    expect(old).toContain("Descargar Engram (9 MB)")
    expect(welcome({ ...ABSENT, engram: { usable: false } })).toContain("Ya tienes Engram, pero")
    for (const html of [own, old]) expect(html).toContain("va aparte")
  })
})

describe("the memory settings", () => {
  it("offers the installation again after a refusal", () => {
    const html = pane({ ...ABSENT, state: "declined" })
    expect(html).toContain("Descargar Engram (9 MB)")
    expect(html).toContain("página oficial de Engram en GitHub")
    expect(html).not.toContain("Reparar")
    const own = pane({ ...ABSENT, engram: { version: "3.8.0", usable: true } })
    expect(own).toContain("no descarga nada")
    expect(own).toContain("Usar mi Engram")
    const searching = pane({ ...ABSENT, checking: true })
    expect(searching).toContain("Buscando si ya tienes Engram")
    expect(searching).toMatch(/<button[^>]*disabled/)
  })

  it("shows the state, the version and its actions", () => {
    const html = pane(READY)
    for (const text of ["Funciona", "Engram 3.8.0", "Comprobar", "Reparar"]) {
      expect(html).toContain(text)
    }
    expect(html).not.toContain("Actualizar")
    const update = pane({ ...READY, latest: "3.9.0" })
    expect(update).toContain("Hay una versión nueva: 3.9.0")
    expect(update).toContain("Actualizar")
    expect(pane({ ...READY, state: "stopped" })).toContain("Detenida")
    expect(pane({ ...READY, state: "working", task: "update", percent: 7 })).toContain("7 %")
  })
})

describe("the memory bridge", () => {
  it("reports a missing or failing bridge", async () => {
    expect(readMemoryBridge({})).toBeUndefined()
    expect(await askMemory(undefined)).toEqual({ ok: false, message: NO_MEMORY_BRIDGE_MESSAGE })
    const broken = async () => {
      throw new Error("roto")
    }
    const bridge = {
      memoryStatus: broken,
      changeMemory: broken,
      memoryEntries: broken,
      setObsidianFolder: broken,
    }
    expect(await askMemory(bridge)).toEqual({ ok: false, message: "roto" })
    expect(await askEntries(bridge, {})).toMatchObject({ ok: false })
    expect(await askEntries(undefined, {})).toMatchObject({ ok: false })
  })
})

describe("what is remembered of a client", () => {
  const view = (changes: Partial<ClientMemoryViewProps>) =>
    renderToStaticMarkup(
      createElement(ClientMemoryView, {
        title: "Lo que Aivora recuerda",
        desc: "",
        view: undefined,
        outcome: undefined,
        query: "",
        confirming: false,
        busy: false,
        editing: new Map(),
        onView: () => undefined,
        onQuery: () => undefined,
        onConfirming: () => undefined,
        onForget: () => undefined,
        onApprove: () => undefined,
        onEditing: () => undefined,
        onEdit: () => undefined,
        ...changes,
      }),
    )
  const at = "2026-12-22T10:00:00Z"
  const outcome = {
    ok: true,
    entries: [
      { kind: "memory", id: 1, title: "Tono", text: "Cercano", at },
      { kind: "message", id: 1, text: "Hola", at },
    ],
    total: 3,
    counts: { pending: 0, approved: 0, memories: 3 },
  } as const

  it("lists, searches and deletes one entry or everything", () => {
    const html = view({ outcome })
    for (const text of ["Cercano", "Borrar: Tono", "Borrar: Hola", "Buscar", "2 de 3"]) {
      expect(html).toContain(text)
    }
    expect(html).toContain("Borrar todo…")
    expect(html).not.toContain("No se puede deshacer")
    expect(view({ outcome, confirming: true })).toContain("No se puede deshacer")
  })

  const approved = { author: "Ana", at }
  const withLesson = (lesson: MemoryLesson) => ({
    ...outcome,
    entries: [{ ...outcome.entries[0], lesson }, outcome.entries[1]],
  })

  it("offers to approve a pending lesson, and never a message", () => {
    expect(view({ outcome })).not.toContain("Aprobar")
    const pending = view({ outcome: withLesson({ revision: 1, state: "pending" }) })
    for (const text of ["Pendiente", "Aprobar: Tono", "Editar: Tono", "Descartar: Tono"]) {
      expect(pending).toContain(text)
    }
    expect(pending).not.toContain("Aprobar: Hola")
    expect(pending).not.toContain("Editar: Hola")
    const done = view({ outcome: withLesson({ revision: 1, state: "approved", approved }) })
    expect(done).toContain("Aprobada · Ana")
    expect(done).not.toContain("Aprobar: Tono")
    const changed = view({ outcome: withLesson({ revision: 2, state: "pending", approved }) })
    expect(changed).toContain("Se conserva la versión aprobada (Ana")
    expect(changed).toContain("Aprobar: Tono")
  })

  it("edits a lesson in place and warns when it was approved", () => {
    const html = view({
      outcome: withLesson({ revision: 1, state: "approved", approved }),
      editing: new Map([[1, { id: 1, revision: 1, title: "Tono", text: "Formal" }]]),
    })
    for (const text of ["Texto de la lección", "Formal", "tendrás que aprobarla otra vez"]) {
      expect(html).toContain(text)
    }
    expect(html).toContain("Borrar: Hola")
  })

  const counts = { pending: 2, approved: 1, memories: 7 }

  it("separates what waits, what was approved and the memories, each with its count", () => {
    const html = view({ view: "pending", outcome: { ...outcome, counts } })
    const tabs = [...html.matchAll(/<button[^>]*role="tab"[^>]*>(.*?)<\/button>/g)].map(([, tab]) =>
      tab?.replace(/<[^>]*>/g, " ").trim(),
    )
    expect(tabs).toEqual(["Por aprobar 2", "Lecciones aprobadas 1", "Recuerdos 7"])
    expect(html).toContain('aria-label="Buscar en: Por aprobar"')
    expect(html).not.toContain("overflow-y-auto")
    expect(view({ outcome })).not.toContain('role="tab"')
  })

  it("opens what waits first and otherwise the first view with something", () => {
    expect(firstView(counts)).toBe("pending")
    expect(firstView({ ...counts, pending: 0 })).toBe("approved")
    expect(firstView({ pending: 0, approved: 0, memories: 7 })).toBe("memories")
    expect(firstView({ pending: 0, approved: 0, memories: 0 })).toBe("pending")
  })

  it("offers to delete everything of the client from an empty view", () => {
    const empty = { ...outcome, entries: [], total: 0, counts: { ...counts, pending: 0 } }
    const html = view({ view: "pending", outcome: empty, confirming: true })
    expect(html).toContain("No hay lecciones por aprobar.")
    expect(html).toContain("todo lo de este cliente")
  })

  it("does not lose a lesson that is being edited and is not in the list", () => {
    const editing = new Map([[9, { id: 9, revision: 1, title: "Horario", text: "De 9 a 5" }]])
    const html = view({ view: "memories", outcome: { ...outcome, counts }, editing })
    expect(html).toContain("Tienes a medio editar «Horario»")
    expect(html).toContain("Descartar cambios")
  })

  it("keeps the list and explains a failed review", () => {
    const failure = { ok: false, message: "No disponible." } as const
    const approve = { id: 1, revision: 1 }
    const kept = afterChange(outcome, failure, { approve })
    expect(kept).toEqual({ ...outcome, refusal: "No disponible." })
    expect(view({ outcome: kept })).toContain("No disponible.")
    expect(afterChange(outcome, failure, { forget: "all" })).toBe(failure)
    expect(afterChange(undefined, failure, { approve })).toBe(failure)
  })

  it("does not offer to delete everything from a search result", () => {
    expect(view({ outcome, query: "tono" })).not.toContain("Borrar todo")
    const none = {
      ok: true,
      entries: [],
      total: 0,
      counts: { pending: 0, approved: 0, memories: 0 },
    } as const
    expect(view({ outcome: none, query: "tono" })).toContain("No hay resultados.")
    expect(view({ outcome: none })).toContain("Todavía no hay nada guardado.")
  })

  it("says what remains after deleting and why it failed", () => {
    expect(view({ outcome: { ...outcome, remains: "Queda una copia." } })).toContain(
      "Queda una copia.",
    )
    expect(view({ outcome: { ok: false, message: "No disponible." } })).toContain("No disponible.")
  })
})
