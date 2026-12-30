import type { MemoryLesson, MemoryStatus } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import {
  afterChange,
  askEntries,
  ClientMemoryView,
  type ClientMemoryViewProps,
} from "../src/memory/client-memory"
import { askMemory, NO_MEMORY_BRIDGE_MESSAGE, readMemoryBridge } from "../src/memory/memory-status"
import { MemoryPaneView } from "../src/settings/panes/memory-pane"

const ABSENT: MemoryStatus = { state: "absent", checking: false, downloadBytes: 8_944_714 }
const READY: MemoryStatus = { ...ABSENT, state: "ready", version: "3.8.0" }

const props = (status: MemoryStatus) => ({ status, error: undefined, onChange: () => undefined })
const pane = (status: MemoryStatus) =>
  renderToStaticMarkup(createElement(MemoryPaneView, props(status)))

describe("the memory settings", () => {
  it("offers the installation again after a refusal", () => {
    const html = pane({ ...ABSENT, state: "declined" })
    expect(html).toContain("Activar la memoria (9 MB)")
    expect(html).toContain("página oficial de Engram en GitHub")
    expect(html).not.toContain("Reparar")
    const own = pane({ ...ABSENT, engram: { version: "3.8.0", usable: true } })
    expect(own).toContain("no descarga nada")
    expect(own).toContain("Activar la memoria (sin descarga)")
    const old = pane({
      ...ABSENT,
      engram: { version: "3.7.0", usable: false, required: "3.8.0" },
    })
    expect(old).toContain("Tienes Engram 3.7.0 y Aivora necesita la 3.8.0 o posterior.")
    expect(old).toContain("Buscar de nuevo")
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
        outcome: undefined,
        query: "",
        confirming: false,
        busy: false,
        editing: undefined,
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
      editing: { id: 1, revision: 1, title: "Tono", text: "Formal" },
    })
    for (const text of ["Texto de la lección", "Formal", "tendrás que aprobarla otra vez"]) {
      expect(html).toContain(text)
    }
    expect(html).toContain("Borrar: Hola")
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
    const none = { ok: true, entries: [], total: 0 } as const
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
