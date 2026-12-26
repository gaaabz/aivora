import { mkdtempSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BrandAction, BrandDraft, BrandEvidence, BrandValue } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { BrandStore } from "../src/brand/brand-store.ts"
import { brandNotices, brandSummary } from "../src/brand/brand-style.ts"
import { readFontFile } from "../src/brand/font-file.ts"
import { decodePng, measureColors, type Raster, sharedColors } from "../src/brand/measure.ts"
import { answerBrand, answerBrandCommand, answerBrandPost } from "../src/brand/routes.ts"
import { ClientsStore } from "../src/clients/clients-store.ts"
import { writeRecord } from "../src/database.ts"
import { pageFonts } from "../src/designs/design-renderer.ts"
import { LibraryStore } from "../src/library/library-store.ts"
import { removeData } from "./lib/database.ts"
import { ttfOf } from "./lib/font.ts"
import { paintedPng } from "./lib/png.ts"

const CREAM = [255, 241, 220] as const
const RED = [224, 69, 43] as const
const TEAL = [15, 76, 74] as const
const SEEN: BrandEvidence = { images: ["ref-1"], person: false }

let dir: string
let sol: string
let luna: string
let store: BrandStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-brand-"))
  const clients = new ClientsStore({ dir })
  const add = (name: string) =>
    clients.save({ name, initials: "CL", color: "#22C55E", brandNotes: "" }).at(-1)?.id as string
  sol = add("Sol")
  luna = add("Luna")
  store = new BrandStore({ dir, clients })
})

afterEach(() => {
  removeData(dir)
})

const color = (hex: string, text = "Titulares"): BrandValue => ({ kind: "color", hex, text })
const draftOf = (value: BrandValue, evidence = SEEN): BrandDraft => ({ value, evidence })
const propose = (value: BrandValue, replaces?: string, evidence = SEEN) =>
  store.propose(
    sol,
    [{ draft: draftOf(value, evidence), ...(replaces === undefined ? {} : { replaces }) }],
    [],
    [],
  )[0]
const apply = (action: BrandAction) =>
  store.apply({ clientId: sol, revision: store.sheet(sol).revision, action })
const acceptAll = () =>
  apply({ kind: "accept", ids: store.sheet(sol).proposals.map(({ id }) => id) })

describe("the brand of a client", () => {
  it("applies nothing until the person accepts, all or in parts", () => {
    const first = propose(color("#E0452B"))?.id as string
    propose({ kind: "cta", text: "Escríbenos" })
    expect(store.sheet(sol).items).toEqual([])
    expect(apply({ kind: "accept", ids: [first] })).toMatchObject({
      items: [{ value: { hex: "#E0452B" }, evidence: SEEN }],
      proposals: [{ draft: { value: { kind: "cta" } } }],
    })
    expect(store.sheet(luna)).toMatchObject({ items: [], proposals: [] })
  })

  it("never overwrites a confirmed value and can go back", () => {
    propose(color("#E0452B"))
    const [item] = acceptAll().items
    expect(propose(color("#E1462C"))?.refusal).toContain(item?.id)
    propose(color("#0F4C4A"), item?.id)
    expect(store.sheet(sol).items[0]?.value).toEqual(color("#E0452B"))
    const changed = acceptAll()
    expect(changed.items).toMatchObject([{ id: item?.id, value: color("#0F4C4A") }])
    const restored = apply({ kind: "restore", at: changed.versions[0]?.at as string })
    expect(restored.items[0]?.value).toEqual(color("#E0452B"))
    expect(restored.versions).toHaveLength(2)
  })

  it("does not insist on what the person discarded unless they ask", () => {
    const id = propose(color("#E88BB0"))?.id as string
    apply({ kind: "reject", ids: [id] })
    expect(propose(color("#E88BB0"))?.refusal).toBeDefined()
    expect(propose(color("#E88BB0"), undefined, { images: [], person: true })?.id).toBeDefined()
  })

  it("saves a correction as the word of the person", () => {
    const id = propose(color("#E0452B"))?.id as string
    expect(apply({ kind: "save", id, value: color("#D0351B") })).toMatchObject({
      items: [{ id, value: { hex: "#D0351B" }, evidence: { images: [], person: true } }],
      proposals: [],
    })
  })

  it("refuses a change made over an old view, and survives a broken record", () => {
    propose(color("#E0452B"))
    const { revision, proposals } = store.sheet(sol)
    acceptAll()
    const action = { kind: "accept", ids: proposals.map(({ id }) => id) } as const
    expect(() => store.apply({ clientId: sol, revision, action })).toThrow(/cambió/)
    writeRecord(dir, `brand/${sol}/brand.json`, "{")
    expect(store.sheet(sol).items).toEqual([])
  })

  it("protects the images it uses", () => {
    propose(color("#E0452B"))
    expect(store.uses(sol, "ref-1")).toBe(true)
    expect(store.uses(sol, "other")).toBe(false)
  })

  it("answers its routes with a status the window can read", async () => {
    const surface = { store, bundledFont: () => undefined }
    expect((await answerBrand(surface, new URLSearchParams({ client: sol }))).status).toBe(200)
    expect((await answerBrand(surface, new URLSearchParams({ client: "nadie" }))).status).toBe(404)
    expect((await answerBrandCommand(surface, "{")).status).toBe(400)
    const stale = { clientId: sol, revision: 9, action: { kind: "remove", id: "x" } }
    expect((await answerBrandCommand(surface, JSON.stringify(stale))).status).toBe(409)
  })
})

describe("posts saved from the browser", () => {
  const LINK = "https://www.instagram.com/p/A/"
  const picture = (paint: typeof RED | typeof TEAL) =>
    paintedPng(8, 8, () => paint).toString("base64")

  function saver() {
    const library = new LibraryStore({
      dir,
      clients: new ClientsStore({ dir }),
      lotes: { list: () => ({ lotes: [], pieces: [] }) } as never,
      converter: {} as never,
      inBrand: (clientId, id) => store.uses(clientId, id),
    })
    const save = async (change: Record<string, unknown> = {}) => {
      const body = {
        clientId: sol,
        source: "own",
        network: "instagram",
        text: "Hoy hay pan",
        link: LINK,
        image: picture(RED),
        ...change,
      }
      const surface = { store, bundledFont: () => undefined }
      const { status, body: answer } = await answerBrandPost(surface, library, JSON.stringify(body))
      return { status, ...(JSON.parse(answer) as { outcome?: string; error?: string }) }
    }
    const references = () => store.sheet(sol).items.map(({ value }) => value)
    return { library, save, references }
  }

  it("keeps the image in the library and the post as a reference", async () => {
    const { library, save, references } = saver()
    expect(await save()).toMatchObject({ status: 200, outcome: "saved" })
    const [file] = library.list(sol)
    expect(file?.name).toBe("Publicación de Instagram")
    expect(references()).toEqual([
      {
        kind: "reference",
        imageId: file?.file.id,
        source: "own",
        network: "instagram",
        text: "Hoy hay pan",
        link: LINK,
      },
    ])
    expect(store.sheet(sol).proposals).toEqual([])
  })

  it("does not repeat a post, and completes it when more is known", async () => {
    const { library, save, references } = saver()
    await save({ text: "" })
    expect(await save({ text: "", image: picture(TEAL) })).toMatchObject({ outcome: "repeated" })
    expect(await save()).toMatchObject({ outcome: "completed" })
    expect(await save({ text: "Otra cosa" })).toMatchObject({ outcome: "repeated" })
    expect(references()).toMatchObject([{ text: "Hoy hay pan", link: LINK }])
    expect(library.list(sol)).toHaveLength(1)
  })

  it("recognises a screen saved twice without text or link", async () => {
    const { save, references } = saver()
    const screen = { text: "", link: undefined }
    await save(screen)
    expect(await save(screen)).toMatchObject({ outcome: "repeated" })
    expect(await save({ ...screen, image: picture(TEAL) })).toMatchObject({ outcome: "saved" })
    expect(references()).toHaveLength(2)
  })

  it("stops at the limit and refuses a broken image without leaving files", async () => {
    const { library, save } = saver()
    expect(await save({ image: "AAAA" })).toMatchObject({ status: 400 })
    for (let at = 0; at < 24; at += 1) {
      await save({ text: `Pan ${at}`, link: `https://www.instagram.com/p/A${at}/` })
    }
    expect(await save({ text: "Uno más" })).toMatchObject({ status: 409, error: "too_many" })
    expect(library.list(sol)).toHaveLength(24)
  })

  it("keeps the link when the agent proposes a change to that post", async () => {
    const { save, references } = saver()
    await save()
    const [item] = store.sheet(sol).items
    const { link: _link, ...known } = references()[0] as Extract<BrandValue, { kind: "reference" }>
    propose({ ...known, text: "Hoy hay pan caliente" }, item?.id)
    acceptAll()
    expect(references()).toMatchObject([{ text: "Hoy hay pan caliente", link: LINK }])
  })
})

describe("the fonts of a client", () => {
  it("reads a real font and refuses anything else", () => {
    expect(readFontFile(ttfOf("Miga Display", 700))).toEqual({
      format: "ttf",
      family: "Miga Display",
      weight: "700",
      style: "normal",
    })
    expect(readFontFile(ttfOf("Miga").subarray(0, 200))).toBeUndefined()
    expect(readFontFile(paintedPng(8, 8, () => RED))).toBeUndefined()
  })

  it("keeps each font for its client, replaces the same one and deletes the file", () => {
    store.addFont(sol, "miga.ttf", ttfOf("Miga"))
    const sheet = store.addFont(sol, "miga-2.ttf", ttfOf("Miga"))
    const own = sheet.fonts.filter((font) => font.own)
    expect(own).toMatchObject([{ family: "Miga", name: "miga-2.ttf" }])
    const id = own[0]?.id as string
    expect(store.readFont(sol, id)).toEqual(ttfOf("Miga"))
    expect(store.readFont(luna, id)).toBeUndefined()
    expect(store.ownFonts(luna)).toEqual([])
    apply({ kind: "remove_font", id })
    expect(readdirSync(join(dir, "brand", sol))).toEqual([])
    expect(() => store.addFont(sol, "x.ttf", Buffer.from("nope"))).toThrow(/válido/)
  })

  it("never lets the browser slant or thicken the only file of a family", () => {
    const font = {
      id: "f",
      family: "Miga",
      weight: "400",
      style: "normal",
      file: "f.ttf",
      format: "ttf",
    } as const
    const own = pageFonts([font])
      .flatMap(({ css }) => css.split("@font-face"))
      .filter((face) => face.includes('"Miga"'))
    expect(own).toHaveLength(2)
    expect(own.join()).toContain("font-style:italic")
    expect(own.every((face) => face.includes("font-weight:1 1000"))).toBe(true)
  })
})

describe("the measured colours", () => {
  const post = (band: readonly [number, number, number]) =>
    measureColors(decodePng(paintedPng(540, 540, (_x, y) => (y >= 480 ? band : CREAM))) as Raster)

  it("takes exact values, their share and their place from the pixels", () => {
    const [ground, band] = post(TEAL)
    expect(ground).toMatchObject({ hex: "#FFF1DC", flat: true })
    expect(band).toMatchObject({ hex: "#0F4C4A", flat: true })
    expect(band?.share).toBeCloseTo(60 / 540, 1)
    expect(Math.abs((band?.box[1] ?? 0) - 960)).toBeLessThan(12)
  })

  it("joins the colours that repeat and tells apart the ones that do not", () => {
    const shared = sharedColors(
      new Map([
        ["one", post(TEAL)],
        ["two", post(RED)],
      ]),
    )
    expect(shared[0]).toMatchObject({ hex: "#FFF1DC", images: ["one", "two"] })
    expect(shared.slice(1).every(({ images }) => images.length === 1)).toBe(true)
  })
})

describe("what the agent hears about the brand", () => {
  const own = (imageId: string): BrandDraft =>
    draftOf({ kind: "reference", imageId, source: "own", network: "instagram", text: "" })
  const items = [
    own("a"),
    own("b"),
    own("c"),
    draftOf(color("#F5B32E", "Arco"), { images: ["a", "b", "c"], person: false }),
    draftOf(color("#E88BB0", "Acento"), { images: ["a"], person: false }),
    draftOf({ kind: "font", role: "headline", family: "Shrikhand", seen: "Shrikhand", text: "" }),
  ].map((draft, index) => ({ id: `i${index}`, ...draft }))

  it("names strange colours and fonts, and the constant colours that are missing", () => {
    const notices = brandNotices(
      { colors: [{ hex: "#7A5CFF", where: "fondo" }], families: [{ name: "Anton", size: 90 }] },
      items,
    )
    expect(notices).toHaveLength(3)
    expect(notices.join()).toMatch(/#F5B32E.*#7A5CFF.*Anton/)
    expect(notices.join()).not.toContain("#E88BB0 (")
    expect(
      brandNotices(
        {
          colors: [{ hex: "#F5B32E", where: "fondo" }],
          families: [{ name: "Shrikhand", size: 90 }],
        },
        items,
      ),
    ).toEqual([])
  })

  it("says when a price or a big text is not in the letter of the titles", () => {
    const body: BrandDraft = draftOf({
      kind: "font",
      role: "body",
      family: "Poppins",
      seen: "Poppins",
      text: "",
    })
    const letters = [...items, { id: "body", ...body }]
    const colors = [{ hex: "#F5B32E", where: "fondo" }]
    const used = (size: number) => ({
      colors,
      families: [
        { name: "Shrikhand", size: 100 },
        { name: "Poppins", size },
      ],
    })
    expect(brandNotices(used(120), letters).join()).toContain("Poppins")
    expect(brandNotices(used(40), letters)).toEqual([])
  })

  it("sends a short summary of what is confirmed", () => {
    propose(color("#E0452B"))
    expect(brandSummary(store.sheet(sol))).toBeUndefined()
    acceptAll()
    expect(brandSummary(store.sheet(sol))).toMatchObject({ color: ["#E0452B Titulares"] })
    for (let index = 0; index < 14; index += 1) {
      propose({ kind: "layout", topic: "grid", text: `${index} ${"a".repeat(390)}` })
    }
    acceptAll()
    const summary = brandSummary(store.sheet(sol))
    expect(JSON.stringify(summary).length).toBeLessThan(5_500)
    expect(summary).toHaveProperty("more")
  })
})
