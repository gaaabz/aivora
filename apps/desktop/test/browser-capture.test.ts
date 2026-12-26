import type { WebContents } from "electron"
import { describe, expect, it } from "vitest"

import {
  choosePosts,
  createBrowserCapture,
  type PageMedia,
  type PageRead,
} from "../src/browser-capture.ts"

const IG = "https://www.instagram.com"
const FB = "https://www.facebook.com"
const TT = "https://www.tiktok.com"

const media = (change: Partial<PageMedia> = {}): PageMedia => ({
  box: { x: 0, y: 60, width: 520, height: 540 },
  whole: true,
  density: 2,
  href: "",
  alt: "",
  scope: -1,
  ...change,
})
const tile = (index: number, href: string, change: Partial<PageMedia> = {}): PageMedia =>
  media({ box: { x: index * 172, y: 0, width: 170, height: 220 }, href, ...change })
const page = (change: Partial<PageRead> = {}): PageRead => ({
  signIn: false,
  private: false,
  width: 520,
  height: 600,
  scrollX: 0,
  scrollY: 0,
  ratio: 1,
  media: [],
  scopes: [],
  caption: { text: "", more: false },
  about: { url: "", texts: [] },
  ...change,
})

describe("what one press takes from the page", () => {
  it("takes the open post with its caption and link", () => {
    const read = page({
      media: [media({ scope: 0, alt: "Photo by Sol" })],
      scopes: [{ text: "Hoy  hay pan 🥐\n\n\n\n#sol ", more: false, links: [`${IG}/p/A/c/9/`] }],
    })
    expect(choosePosts("instagram", `${IG}/p/A/`, read)).toEqual({
      choose: false,
      posts: [
        {
          box: read.media[0]?.box,
          density: 2,
          text: "Hoy hay pan 🥐\n\n#sol",
          link: `${IG}/p/A/`,
          gaps: [],
        },
      ],
    })
  })

  it("lets the person choose among the visible thumbnails, without repeating one", () => {
    const { choose, posts } = choosePosts(
      "instagram",
      `${IG}/sol/`,
      page({
        media: [
          tile(0, `${IG}/sol/p/A/`, { alt: "Pan de hoy" }),
          tile(1, `${IG}/sol/reel/B/`, { alt: "Photo by Sol. May be an image of bread." }),
          tile(2, `${IG}/p/A/`),
        ],
      }),
    )
    expect(choose).toBe(true)
    expect(posts).toMatchObject([
      { text: "Pan de hoy", link: `${IG}/p/A/`, gaps: [] },
      { text: "", link: `${IG}/p/B/`, gaps: ["text"] },
    ])
  })

  it("treats the photos of one Facebook post as one post", () => {
    const photos = [1, 2, 3].map((id) => tile(id, `${FB}/photo/?fbid=${id}`, { scope: 0 }))
    const links = [`${FB}/sol`, `${FB}/sol/posts/9?x=1`]
    const read = page({ media: photos, scopes: [{ text: "Dos por uno…", more: true, links }] })
    expect(choosePosts("facebook", `${FB}/sol`, read)).toMatchObject({
      choose: false,
      posts: [{ text: "Dos por uno…", link: `${FB}/sol/posts/9`, gaps: ["rest"] }],
    })
    const album = photos.map((photo) => ({ ...photo, scope: -1 }))
    expect(choosePosts("facebook", `${FB}/sol/photos`, page({ media: album })).choose).toBe(true)
  })

  it("never uses the description of another post", () => {
    const about = { url: `${IG}/p/OTRA/`, texts: ['Sol on Instagram: "otra"'] }
    const read = page({ media: [media()], about })
    expect(choosePosts("instagram", `${IG}/p/A/`, read).posts[0]).toMatchObject({
      text: "",
      gaps: ["text"],
    })
    const own = page({ media: [media()], about: { ...about, url: `${IG}/p/A/` } })
    expect(choosePosts("instagram", `${IG}/p/A/`, own).posts[0]?.text).toBe("otra")
  })

  it("falls back to the screen and says what is missing", () => {
    const small = media({ box: { x: 0, y: 0, width: 90, height: 90 } })
    expect(choosePosts("tiktok", `${TT}/@sol`, page({ media: [small] }))).toEqual({
      choose: false,
      posts: [
        {
          box: { x: 0, y: 0, width: 520, height: 600 },
          density: 1,
          text: "",
          gaps: ["image", "text", "link"],
        },
      ],
    })
  })

  it("cuts a very long text without breaking an emoji", () => {
    const caption = { text: `${"a".repeat(2999)}🥐 fin`, more: false }
    const [post] = choosePosts(
      "tiktok",
      `${TT}/@sol/video/1`,
      page({ media: [media()], caption }),
    ).posts
    expect(post?.text).toBe("a".repeat(2999))
    expect(post?.gaps).toEqual(["rest"])
  })
})

describe("a press on the button", () => {
  function open(reads: readonly PageRead[], change: { url?: string; signInOpen?: boolean } = {}) {
    const commands: string[] = []
    let read = 0
    const contents = {
      getURL: () => change.url ?? `${IG}/p/A/`,
      insertCSS: async () => "css",
      removeInsertedCSS: async () => undefined,
      executeJavaScriptInIsolatedWorld: async () => {
        const answer = reads[Math.min(read, reads.length - 1)]
        read += 1
        return answer
      },
      debugger: {
        isAttached: () => true,
        attach: () => {},
        sendCommand: async (method: string, params: unknown) => {
          commands.push(`${method} ${JSON.stringify(params)}`)
          return { data: "" }
        },
      },
    } as unknown as WebContents
    const image = {
      isEmpty: () => false,
      getSize: () => ({ width: 1040, height: 1080 }),
      crop: () => image,
      resize: () => image,
      toPNG: () => Buffer.from("png"),
    }
    const capture = createBrowserCapture({
      host: () => ({
        clientId: "sol",
        webContents: contents,
        checkDocument: () => undefined,
        signInOpen: () => change.signInOpen === true,
      }),
      decode: () => image,
    })
    return { capture, commands }
  }
  const still = page({ media: [media()], scrollY: 40 })

  it("takes one picture of the visible post at the size of the original", async () => {
    const { capture, commands } = open([still])
    await expect(capture("sol")).resolves.toMatchObject({
      ok: true,
      network: "instagram",
      choose: false,
      posts: [{ image: Buffer.from("png").toString("base64"), link: `${IG}/p/A/` }],
    })
    expect(commands).toEqual([
      `Page.captureScreenshot ${JSON.stringify({
        format: "png",
        clip: { x: 0, y: 100, width: 520, height: 540, scale: 2 },
      })}`,
    ])
  })

  it("takes nothing from another client, a private page or a page that asks to sign in", async () => {
    const cases = [
      [open([still]), "luna"],
      [open([still]), undefined],
      [open([still], { url: `${IG}/direct/t/1/` }), "sol"],
      [open([still], { url: "https://business.facebook.com/latest" }), "sol"],
      [open([still], { signInOpen: true }), "sol"],
      [open([{ ...still, signIn: true }]), "sol"],
      [open([{ ...still, private: true }]), "sol"],
    ] as const
    for (const [{ capture, commands }, clientId] of cases) {
      await expect(capture(clientId)).resolves.toMatchObject({ ok: false })
      expect(commands).toEqual([])
    }
  })

  it("saves nothing when the page keeps moving", async () => {
    const moved = page({ media: [media({ box: { x: 0, y: 10, width: 520, height: 540 } })] })
    const { capture } = open([still, moved, still, moved])
    await expect(capture("sol")).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("se movió"),
    })
  })
})
