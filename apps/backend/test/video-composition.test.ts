import { describe, expect, it } from "vitest"

import skill from "../src/skills/video/skill.json" with { type: "json" }
import { composeImage, composeVideo, VIDEO_LIMITS } from "../src/videos/composition.ts"
import { mp4Info } from "../src/videos/mp4.ts"
import { mp4Of } from "./lib/mp4.ts"

const CSS = "@keyframes in{from{opacity:0}to{opacity:1}}p{animation:in 1s 0.5s both}"
const compose = (html: string, css = CSS, seconds = 6) => composeVideo({ html, css, seconds })

describe("the composition of a video", () => {
  it("accepts the GSAP example of the video guide", () => {
    const guide = skill.document.join("\n")
    const hidden = ".s2,.s3,.s4{visibility:hidden;opacity:0}"
    const from = guide.indexOf("const tl")
    const javascript = guide.slice(from, guide.indexOf("\n\n", from))
    const { document } = composeVideo({
      html: '<section class="scene s1"><p class="in">Uno</p></section><section class="scene s2"><p class="in n">0</p></section>',
      css: `.scene{position:absolute;inset:0}${hidden}`,
      javascript,
      seconds: 4,
    })
    expect(guide).toContain(hidden)
    expect(document).toContain(javascript)
    expect(document).not.toContain("data-no-timeline")
  })

  it("builds the document and lists the images it needs once", () => {
    const { document, images } = compose(
      '<div class="a"><img src="one" alt="Pan"><img src="one"/></div><svg viewBox="0 0 1 1"><path d="M0 0"/></svg>',
    )
    expect(images).toEqual(["one"])
    expect(document).toContain('<img src="assets/one.png" alt="Pan"/>')
    expect(document).toContain('data-duration="6"')
    expect(document).not.toContain("<script")
  })

  it.each([
    "<script>1</script>",
    '<iframe src="x"></iframe>',
    '<p onclick="x">a</p>',
    '<a href="https://example.test">a</a>',
    '<img src="https://example.test/a.png">',
    '<img src="../secret">',
    '<img src="C:/secret.png">',
    "<img src=one>",
    '<p style="background:url(x)">a</p>',
    '<p style="background:&#117;rl(x)">a</p>',
    '<p data-composition-src="x">a</p>',
    "<!-- a -->",
    "<style>p{}</style>",
    "<p>a",
    "a</p>",
    "</div><div>",
    "<p>a</div>",
    "1 < 2",
  ])("refuses the html %s", (html) => {
    expect(() => compose(html)).toThrow(expect.objectContaining({ field: "html" }))
  })

  it.each([
    '@import "x";',
    "@font-face{font-family:a}",
    "p{background:url(https://example.test)}",
    "p{background:image-set('a' 1x)}",
    "p{background:\\75rl(x)}",
    "p{animation:in 1s infinite}",
    "</style><script>1</script>",
  ])("refuses the css %s", (css) => {
    expect(() => compose("<p>a</p>", css)).toThrow(expect.objectContaining({ field: "css" }))
  })

  it("limits the length, the size and the images", () => {
    for (const seconds of [1, 31, Number.NaN]) {
      expect(() => compose("<p>a</p>", CSS, seconds)).toThrow(
        expect.objectContaining({ field: "seconds" }),
      )
    }
    expect(() => compose("a".repeat(VIDEO_LIMITS.source + 1))).toThrow()
    const many = Array.from({ length: VIDEO_LIMITS.images + 1 }, (_, id) => `<img src="i${id}">`)
    expect(() => compose(many.join(""))).toThrow()
  })
})

describe("the clips of a video", () => {
  const clip =
    '<video src="one" data-start="1" data-duration="2.5" data-media-start="4" class="a"></video>'

  it("places the prepared file and only then allows media of the page", () => {
    const { document, clips } = compose(
      `${clip}<video src="one" id="b" data-start="0" data-duration="1" data-has-audio="true"></video>`,
    )
    expect(clips).toEqual([
      { videoId: "one", file: "assets/clip-1.mp4", at: 1, start: 4, seconds: 2.5, sound: false },
      { videoId: "one", file: "assets/clip-2.mp4", at: 0, start: 0, seconds: 1, sound: true },
    ])
    expect(document).toContain('id="aivora-clip-1" src="assets/clip-1.mp4" data-start="1"')
    expect(document).not.toContain("data-media-start")
    expect(document).not.toContain("data-has-audio")
    expect(document).toContain("media-src 'self'")
    expect(compose("<p>a</p>").document).not.toContain("Content-Security-Policy")
    const javascript = "const tl = 1"
    const scripted = composeVideo({ html: "<p>a</p>", css: CSS, seconds: 6, javascript })
    expect(scripted.document).not.toContain("media-src")
  })

  it.each([
    clip.replace("one", "../one"),
    clip.replace("one", "https://example.test/a.mp4"),
    clip.replace("one", "file:///C:/a.mp4"),
    clip.replace(' data-duration="2.5"', ""),
    clip.replace("2.5", "9"),
    clip.replace("2.5", "0.1"),
    clip.replace('"1"', '"-1"'),
    clip.replace('"1"', '"1e1"'),
    clip.replace("class", "poster"),
    clip.replace("></", "><b></b></"),
    clip.replace("></", ">a</"),
    clip.replace("></video>", "/>"),
    '<audio src="one"></audio>',
    '<p data-start="1">a</p>',
    clip.repeat(VIDEO_LIMITS.clips + 1),
  ])("refuses %s", (html) => {
    expect(() => compose(html)).toThrow(expect.objectContaining({ field: "html" }))
  })
})

describe("the JavaScript of a video", () => {
  const scripted = (javascript: string) =>
    composeVideo({ html: "<p>a</p>", css: CSS, seconds: 6, javascript }).document

  it("adds GSAP, the policy and the timeline only when there is code", () => {
    const document = scripted("const tl = 1")
    expect(document).toContain('<script src="gsap.min.js"></script>')
    expect(document).toContain("default-src 'none'")
    expect(document).not.toContain("unsafe-eval")
    expect(document).not.toContain("data-no-timeline")
    expect(document.indexOf("Content-Security-Policy")).toBeLessThan(document.indexOf("<script"))
    const plain = compose("<p>a</p>").document
    expect(plain).toContain("data-no-timeline")
    expect(plain).not.toContain("Content-Security-Policy")
  })

  it("keeps a closing script tag inside the code", () => {
    const document = scripted('const a = "</script><!-- $&"')
    expect(document).toContain('const a = "\\x3C/script>\\x3C!-- $&"')
    expect(document.match(/<\/script>/g)).toHaveLength(4)
  })

  it("limits the length of the code", () => {
    for (const code of [" ", "a".repeat(VIDEO_LIMITS.source + 1)]) {
      expect(() => scripted(code)).toThrow(expect.objectContaining({ field: "javascript" }))
    }
  })
})

describe("the fonts of a video", () => {
  const font = (family: string, path: string) => ({
    family,
    path,
    file: path,
    type: "font/ttf",
    css: `@font-face{font-family:"${family}";src:url("${path}")}`,
  })
  const fonts = [font("Miga Ñu", "brand/a.ttf"), font("Anton", "fonts/Anton.ttf")]
  const video = (css: string, html = "<p>a</p>") => composeVideo({ html, css, seconds: 6 }, fonts)

  it("declares and hands over only the ones it names", () => {
    const { document, fonts: used } = video('p{font-family:"miga ñu",sans-serif}')
    expect(used.map(({ path }) => path)).toEqual(["brand/a.ttf"])
    expect(document).toContain('src:url("brand/a.ttf")')
    expect(document).not.toContain("Anton")
    expect(video("p{color:#fff}").fonts).toEqual([])
  })

  it.each([
    "p{font-family:Poppins}",
    'p{font:italic 700 90px/1.05 "Miga Ñu", Arial}',
    "p{font:700 clamp(40px, 5vw, 90px)/1 Playfair Display,serif!important}",
    ":root{--t:'Miga Ñu', serif}p{font:700 90px/1 var(--t)}",
    "p{font-family:inherit}h1{font:inherit}h2{font-family:sans-serif}",
    "/* font-family:Arial; */p{font-size:90px;--font:Arial}",
  ])("accepts %s", (css) => {
    expect(() => video(css)).not.toThrow()
  })

  it.each([
    ["p{font-family:Arial,Anton}", "<p>a</p>"],
    ["p{font:700 90px/1 Arial}", "<p>a</p>"],
    [":root{--t:Arial}p{font-family:var(--t)}", "<p>a</p>"],
    ["p{color:#fff}", '<p style="font-family:Arial">a</p>'],
  ])("says which ones exist when it refuses %s", (css, html) => {
    expect(() => video(css, html)).toThrow(
      expect.objectContaining({
        field: "css",
        message: expect.stringMatching(/«Arial».*Miga Ñu, Anton, Inter/),
      }),
    )
  })
})

describe("the composition of an image", () => {
  const image = (html: string, css = "p{background:linear-gradient(#fff,#eee)}") =>
    composeImage({ html, css, size: "1080x1350" }, "@font-face{font-family:Inter}")

  it("has the size and the fonts of Aivora, and keeps the rules of a video", () => {
    const { document, images } = image('<main><p>a</p><img src="one" alt=""></main>')
    expect(images).toEqual(["one"])
    expect(document).toContain("width:1080px;height:1350px")
    expect(document).toContain("@font-face{font-family:Inter}")
    expect(document).not.toContain("data-composition-id")
    expect(() => image("<script>1</script>")).toThrow()
    expect(() => image('<video src="one" data-start="0" data-duration="1"></video>')).toThrow()
    expect(() => image("<p>a</p>", "p{background:url(x)}")).toThrow()
  })

  it.each(["@keyframes a{}", "@font-face{}", "@media print{}"])("refuses %s", (css) => {
    expect(() => image("<p>a</p>", css)).toThrow(expect.objectContaining({ field: "css" }))
  })
})

describe("the facts of an mp4", () => {
  it("reads size and length, and refuses anything else", () => {
    const video = mp4Of(1080, 1920, 6000)
    expect(mp4Info(video)).toEqual({ width: 1080, height: 1920, durationMs: 6000 })
    expect(mp4Info(video.subarray(0, 60))).toBeUndefined()
    expect(mp4Info(mp4Of(1080, 1920, 0))).toBeUndefined()
    expect(mp4Info(Buffer.from("not a video"))).toBeUndefined()
  })
})
