import { describe, expect, it } from "vitest"

import { type ClipInput, GRAPH_FILE, planEdit } from "../src/videos/video-edit.ts"
import {
  approach,
  boxOf,
  focusIn,
  placedUntil,
  type ShotInput,
  type Zoom,
} from "../src/videos/video-moves.ts"

const clip = (changes: Partial<ClipInput> = {}): ClipInput => ({
  video: { id: "a", type: "video", mime: "video/mp4", width: 1080, height: 1920 },
  path: "in.mp4",
  source: { index: 0, seconds: 8, color: "", rate: "30/1", sound: true },
  focusX: 0.5,
  focusY: 0.5,
  ...changes,
})
const zoom = (changes: Partial<Zoom> = {}): Zoom => ({
  ...{ start: 1, end: 3, scale: 1.2, kind: "push" },
  ...changes,
})
const photo = (changes: Partial<ShotInput> = {}): ShotInput => ({
  media: { id: "p", type: "image", mime: "image/png", width: 1200, height: 1600 },
  ...{ path: "p.png", start: 2, end: 4, from: 0, place: "full", focusX: 0.5, focusY: 0.5 },
  ...changes,
})
const footage = (changes: Partial<ShotInput> = {}) =>
  photo({
    media: { id: "b", type: "video", mime: "video/mp4", width: 1920, height: 1080 },
    path: "b.mp4",
    source: { index: 0, seconds: 9, color: "", rate: "60/1", sound: true },
    ...changes,
  })
const plan = (
  clips: readonly ClipInput[],
  changes: object = {},
  extra: Parameters<typeof planEdit>[3] = {},
) => planEdit(clips, { fit: "crop", ...changes }, "out", extra)

describe("an approach to a point", () => {
  const corners = (filter: string, frame: number) =>
    Object.fromEntries(
      [...filter.matchAll(/([xy]\d)='([^']+)'/g)].map(([, name, text = ""]) => {
        const kept: number[] = []
        const formula = text.replace(/\bin\b/g, "n").replaceAll(";", ",")
        const run = new Function("W", "H", "n", "st", "ld", "min", `return (${formula})`)
        const st = (at: number, value: number) => {
          kept[at] = value
          return value
        }
        return [name, run(1080, 1920, frame, st, (at: number) => kept[at], Math.min) as number]
      }),
    ) as Record<"x0" | "y0" | "x1" | "y1" | "x2" | "y2" | "x3" | "y3", number>

  it("starts whole, grows without steps back and keeps its point still and inside", () => {
    const filter = approach({ x: 0.3, y: 0.4 }, 1.5, 60)
    let width = 1080
    for (let frame = 1; frame <= 60; frame += 1) {
      const { x0, y0, x1, y1, x2, y2, x3, y3 } = corners(filter, frame)
      expect([x0, y0, x1, y3]).toEqual([x2, y1, x3, y2])
      expect(x1 - x0).toBeLessThanOrEqual(width + 1e-9)
      expect((324 - x0) / (x1 - x0)).toBeCloseTo(0.3)
      expect((768 - y0) / (y2 - y0)).toBeCloseTo(0.4)
      expect(Math.min(x0, y0)).toBeGreaterThanOrEqual(0)
      width = x1 - x0
    }
    expect(corners(filter, 1)).toMatchObject({ x0: 0, y0: 0, x1: 1080, y2: 1920 })
    expect(width).toBeCloseTo(1080 / 1.5)
  })

  it("goes on in the next clip where it was", () => {
    const point = { x: 0.5, y: 0.5 }
    expect(corners(approach(point, 1.2, 60, { first: 20 }), 1)).toEqual(
      corners(approach(point, 1.2, 60), 21),
    )
  })

  it("follows the focus of a clip into the finished picture", () => {
    const wide = { width: 1920, height: 1080 }
    const tall = { width: 1080, height: 1920 }
    const near = (whole: boolean, at: { x: number; y: number }, x: number, y: number) => {
      const found = focusIn(tall, wide, whole, at)
      expect(found.x).toBeCloseTo(x)
      expect(found.y).toBeCloseTo(y)
    }
    near(false, { x: 0.6, y: 0.4 }, 0.5, 0.4)
    near(false, { x: 1, y: 0 }, 1, 0)
    near(true, { x: 0.2, y: 0.5 }, 0.2, 0.5)
    near(true, { x: 0, y: 0 }, 0, 0.342)
  })
})

describe("the seconds of zooms and support shots", () => {
  it("are those of the finished video, and the ones that no longer exist are named", () => {
    const { inside, placed } = placedUntil(
      [zoom(), zoom({ start: 7, end: 12 }), zoom({ start: 9.8, end: 12 })],
      10,
    )
    expect(inside.map(({ start, end }) => [start, end])).toEqual([
      [1, 3],
      [7, 10],
    ])
    expect(placed).toEqual({ shown: 2, late: [3], shortened: [2] })
  })
})

describe("the plan of a dynamic edit", () => {
  it("is the same as before without zooms, shots or transitions", () => {
    const { graph, args } = plan([clip(), clip()], { zooms: [] }, { shots: [] })
    expect(graph).toBeUndefined()
    expect(args).toEqual(plan([clip(), clip()]).args)
    expect(args).toContain("-filter_complex")
  })

  it("moves only the frames of the zoom, in whole frames, and joins them again", () => {
    const { graph = "", args, seconds } = plan([clip()], { zooms: [zoom()] })
    expect(args).toContain("-/filter_complex")
    expect(args).toContain(GRAPH_FILE)
    expect(graph).toContain("trim=start_frame=0:end_frame=30,")
    expect(graph).toContain("trim=start_frame=30:end_frame=90,")
    expect(graph).toContain("trim=start_frame=90,")
    expect(graph.match(/perspective=/g)).toHaveLength(1)
    expect(graph).toContain("concat=n=3:v=1:a=0,settb=1/30,setpts=N")
    expect(graph).not.toContain("zoompan")
    expect(seconds).toBe(8)
  })

  it("jumps closer without moving, and keeps the point in its place", () => {
    const { graph } = plan([clip()], { zooms: [zoom({ kind: "cut", x: 0.5, y: 0.25 })] })
    expect(graph).not.toContain("perspective=")
    expect(graph).toContain("crop=w=1080:h=1920:x=108:y=96")
  })

  it("uses the original resolution while there is some and says when there is not", () => {
    const video = { ...clip().video, width: 2160, height: 3840 }
    const large = plan([clip({ video })], { shape: "9:16", zooms: [zoom({ scale: 1.5 })] })
    expect(large.graph).toContain("crop=w=1620:h=2880")
    expect(large.moves.zooms.enlarged).toEqual([])
    const own = plan([clip()], { zooms: [zoom({ start: 4, end: 5 }), zoom()] })
    expect(own.moves.zooms.enlarged).toEqual([1, 2])
  })

  it("counts the zoom after the silences and words that were cut", () => {
    const cuts = [
      { start: 1, end: 3, words: [{ text: "eh", start: 1, end: 3 }] },
      { start: 5, end: 6 },
    ]
    const {
      graph = "",
      moves,
      seconds,
    } = plan([clip({ cuts })], {
      zooms: [zoom({ start: 4, end: 9 }), zoom({ start: 6, end: 8 })],
    })
    expect(seconds).toBeCloseTo(5)
    expect(moves.zooms).toMatchObject({ shown: 1, late: [2], shortened: [1] })
    expect(graph.indexOf("select=")).toBeLessThan(graph.indexOf("split="))
    expect(graph).toContain("trim=start_frame=120,")
  })

  it("continues a zoom over a join and in every shape", () => {
    const two = [clip({ end: 2 }), clip()]
    for (const fit of ["crop", "blur", "#112233"]) {
      const { graph = "" } = plan(two, { fit, shape: "4:5", zooms: [zoom()] })
      expect(graph.match(/perspective=/g)).toHaveLength(2)
      expect(graph).toContain("(in-1+30)/59")
      const made = [...graph.matchAll(/\]?([^;[\]]*)((?:\[\w+\])+)(?=;|$)/g)].flatMap(
        ([, , pads = ""]) => pads.match(/\w+/g) ?? [],
      )
      expect(new Set(made).size).toBe(made.length)
    }
  })

  it("covers the picture and never its voice, under the subtitles", () => {
    const music = { path: "song.m4a", start: 0, volume: "low" } as const
    const shots = [photo(), footage({ start: 5, end: 7, from: 1.5, place: "top" })]
    const { graph = "", args } = plan(
      [clip()],
      { zooms: [zoom({ start: 0, end: 1 })] },
      { shots, music, subtitles: true },
    )
    const line = args.join(" ")
    expect(line).toContain("-f png_pipe -codec_whitelist png")
    expect(line).toContain("-ss 1.5 -t 2 -protocol_whitelist file,pipe")
    expect(line.indexOf("song.m4a")).toBeLessThan(line.indexOf("p.png"))
    expect(graph).toContain("[1:a:0]")
    expect(graph).toContain("[2:v:0]")
    expect(graph).toContain("loop=loop=59:size=1")
    expect(graph).toContain("setpts=N+60[s2]")
    expect(graph).toContain("[3:0]fps=30/1")
    expect(graph).toContain("crop=w=1080:h=960")
    expect(graph).toContain("trim=end_frame=60,setpts=N+150")
    expect(graph).not.toMatch(/\[[23]:a/)
    const order = ["[shown]fps", "[c0][s2]overlay", "[c1][s3]overlay", "[c2]ass="]
    const places = order.map((text) => graph.indexOf(text))
    expect(places).not.toContain(-1)
    expect(places).toEqual(places.toSorted((one, other) => one - other))
  })

  it("leaves out a support shot after the end", () => {
    const { graph, moves, args } = plan(
      [clip({ end: 3 })],
      {},
      { shots: [photo({ start: 5, end: 7 })] },
    )
    expect(moves.shots).toEqual({ shown: 0, late: [1], shortened: [] })
    expect(graph).toBeUndefined()
    expect(args.join(" ")).not.toContain("p.png")
  })

  it("splits the frame in halves that touch", () => {
    const frame = { width: 1080, height: 1350 }
    const [top, bottom] = [boxOf("top", frame), boxOf("bottom", frame)]
    expect(top.height + bottom.height).toBe(1350)
    expect(bottom.y).toBe(top.height)
    expect(boxOf("right", frame)).toEqual({ x: 540, y: 0, width: 540, height: 1350 })
  })

  it("keeps the length with every transition and fades the edges of the sound", () => {
    for (const transition of ["dissolve", "slide", "zoom", "black"] as const) {
      const { graph = "", seconds } = plan([clip(), clip({ transition }), clip({ end: 2 })])
      expect(seconds).toBe(18)
      expect(graph).toContain("afade=t=out:st=7.97:d=0.03[a0]")
      expect(graph).toContain("afade=t=in:d=0.03[a1]")
      expect(graph).toContain("concat=n=3:v=1:a=1[shown][joined]")
      expect(graph).not.toContain("xfade")
      if (transition === "black") {
        expect(graph).toContain("fade=t=out:s=234:n=6[v0]")
        expect(graph).toContain("fade=t=in:s=0:n=6[v1]")
      } else {
        expect(graph).toContain("split[v0][t1]")
        expect(graph).toContain("trim=start_frame=240:end_frame=252")
        expect(graph).toContain("[n1][o1]overlay=")
      }
    }
  })

  it("fits in one command of Windows at its limit", () => {
    const path = `C:/Users/${"x".repeat(200)}/clip.mp4`
    const clips = Array.from({ length: 10 }, () => clip({ path, transition: "slide" }))
    const shots = Array.from({ length: 20 }, (_, at) =>
      footage({ path, start: 3 * at, end: 3 * at + 2 }),
    )
    const zooms = Array.from({ length: 40 }, (_, at) => zoom({ start: 2 * at, end: 2 * at + 1 }))
    const { args } = plan(clips, { zooms }, { shots, subtitles: true })
    expect(args.join(" ").length).toBeLessThan(31_000)
  })
})
