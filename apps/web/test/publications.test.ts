import type { Client, Piece, Publication, PublicationsOutcome } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { ClientsProvider } from "../src/clients/clients-context"
import { MetaPublication } from "../src/publications/meta-publication"
import { PublicationPanelView } from "../src/publications/publication-panel"
import { PublicationsProvider } from "../src/publications/publications-context"
import {
  createPublicationsStore,
  NO_PUBLICATIONS_BRIDGE_MESSAGE,
  type PublicationsState,
  readPublicationsBridge,
} from "../src/publications/publications-store"
import { CLIENTS } from "./clients-fixture"
import { at, piece } from "./lotes-fixture"

const RUNNING: Publication = {
  id: "x",
  pieceId: "p1",
  clientId: "ca",
  revision: 1,
  network: "facebook",
  mode: "now",
  account: "Café Andino",
  status: "running",
  startedAt: "2026-12-22T10:00:00.000Z",
  steps: [{ at: "2026-12-22T10:00:01.000Z", text: "Abrió Meta" }],
}
const DOUBTFUL: Publication = { ...RUNNING, status: "doubtful", reason: "Compruébalo en Meta." }
const SCHEDULED: Partial<Piece> = {
  status: "scheduled",
  network: "facebook",
  schedule: at("2099-12-17"),
}

function action(
  change: Partial<Piece>,
  state: PublicationsState = { publications: [] },
  accounts: Partial<Client> = { facebookAccount: "Café Andino" },
): string {
  const clients = CLIENTS.map((client) => ({ ...client, ...accounts }))
  return renderToStaticMarkup(
    createElement(
      ClientsProvider,
      { initialState: { status: "ready", clients } },
      createElement(
        PublicationsProvider,
        { initialState: state },
        createElement(MetaPublication, { piece: piece({ ...SCHEDULED, ...change }) }),
      ),
    ),
  )
}

describe("the publication of a piece", () => {
  it("schedules a future piece and publishes a past one, naming the account", () => {
    expect(action({})).toContain("Programar en Meta")
    expect(action({})).toContain("Café Andino")
    expect(action({ schedule: at("2020-12-17") })).toContain("Publicar ahora en Meta")
  })

  it("starts on Facebook without a page, and never shows an empty name", () => {
    const html = action({}, undefined, {})
    expect(html).not.toMatch(/disabled=""[^>]*>Programar en Meta/)
    expect(html).toContain("la página que elijas")
    expect(html).not.toContain("«»")
  })

  it("says why it cannot start", () => {
    expect(action({ network: "instagram" })).toMatch(/disabled=""[^>]*>Programar en Meta/)
    expect(action({}, { publications: [RUNNING], shown: RUNNING })).toContain(
      "Ya hay una publicación en marcha.",
    )
  })

  it("offers nothing before the piece is scheduled or in other networks", () => {
    expect(action({ status: "approved" })).toBe("")
    expect(action({ network: "linkedin" })).toBe("")
  })

  it("asks the person about a doubtful piece, but not while it is running", () => {
    const doubtful = { status: "doubtful", failure: "No se sabe." } as const
    const html = action(doubtful)
    for (const label of ["Se publicó", "Quedó programada en Meta", "No se publicó"]) {
      expect(html).toContain(label)
    }
    expect(action(doubtful, { publications: [RUNNING], shown: RUNNING })).toBe("")
  })

  it("shows Meta's answer", () => {
    const evidence = { text: "Tu publicación está publicada", link: "https://www.facebook.com/x" }
    const html = action({ status: "published", evidence })
    expect(html).toContain(evidence.text)
    expect(html).toContain(evidence.link)
  })
})

describe("the publication panel", () => {
  const view = (publication: Publication, remote = false) =>
    renderToStaticMarkup(
      createElement(PublicationPanelView, {
        publication,
        stopping: false,
        remote,
        onStop: vi.fn(),
        onClose: vi.fn(),
      }),
    )

  it("shows the steps and can be stopped while it runs", () => {
    const html = view(RUNNING)
    expect(html).toContain("Abrió Meta")
    expect(html).toContain("Detener")
    expect(html).not.toContain("Cerrar")
  })

  it("says what the job needs from the person", () => {
    const signIn = view({ ...RUNNING, request: { need: "sign_in" } })
    expect(signIn).toContain("Inicia sesión en Facebook")
    expect(signIn).toContain("Detener")
    const choose: Publication = { ...RUNNING, request: { need: "choose_page" } }
    expect(view(choose)).toContain("Usar esta página")
    expect(view(choose, true)).not.toContain("Usar esta página")
    const confirm = view({
      ...RUNNING,
      request: { need: "confirm_page", pageName: "Café Lima", sharedWith: ["Luna"] },
    })
    expect(confirm).toContain('value="Café Lima"')
    expect(confirm).toContain("ya está vinculada a: Luna")
  })

  it("offers to link the page again", () => {
    const stopped = { ...RUNNING, status: "stopped", reason: "Otra página." } as const
    expect(view({ ...stopped, relink: true })).toContain("Vincular la página otra vez")
    expect(view(stopped)).not.toContain("Vincular la página otra vez")
  })

  it("shows the reason at the end", () => {
    const html = view(DOUBTFUL)
    expect(html).toContain("Compruébalo en Meta.")
    expect(html).toContain("Cerrar")
    expect(html).not.toContain("Detener")
  })
})

describe("the publications store", () => {
  const listed = (...publications: Publication[]): PublicationsOutcome => ({
    ok: true,
    publications,
  })

  it("recognizes only a complete bridge and says when there is none", async () => {
    expect(readPublicationsBridge({ listPublications: vi.fn() })).toBeUndefined()
    const store = createPublicationsStore(undefined)
    await expect(store.change({ kind: "stop", id: "x" })).resolves.toBe(
      NO_PUBLICATIONS_BRIDGE_MESSAGE,
    )
  })

  it("shows what runs until the person closes it, and tells once when it ends", async () => {
    const answers = [listed(RUNNING), listed(DOUBTFUL), listed(DOUBTFUL)]
    const onEnded = vi.fn()
    const next = async () => answers.shift() ?? listed(DOUBTFUL)
    const store = createPublicationsStore(
      { listPublications: next, changePublication: next },
      onEnded,
    )
    await store.load()
    store.dismiss()
    expect(store.getSnapshot().shown).toEqual(RUNNING)
    expect(onEnded).not.toHaveBeenCalled()
    await store.load()
    await store.load()
    expect(store.getSnapshot().shown).toEqual(DOUBTFUL)
    expect(onEnded).toHaveBeenCalledTimes(1)
    store.dismiss()
    await store.load()
    expect(store.getSnapshot().shown).toBeUndefined()
  })

  it("does not open old publications", async () => {
    const list = async () => listed(DOUBTFUL)
    const store = createPublicationsStore({ listPublications: list, changePublication: list })
    await store.load()
    expect(store.getSnapshot()).toEqual({ publications: [DOUBTFUL] })
  })
})
