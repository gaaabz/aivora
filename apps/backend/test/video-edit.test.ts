import { describe, expect, it } from "vitest"

import { MOST_CUTS } from "../src/videos/silences.ts"
import {
  type ClipInput,
  clipArgs,
  deadParts,
  fitWeight,
  gainOf,
  mixArgs,
  movingParts,
  planEdit,
  sheetTimes,
  stillParts,
  tooStill,
} from "../src/videos/video-edit.ts"

const clip = (changes: Partial<ClipInput> = {}, sound = true, rate = "30/1"): ClipInput => ({
  video: { id: "a", type: "video", mime: "video/mp4", width: 1280, height: 720 },
  path: "in.mp4",
  source: { index: 0, seconds: 8, color: "", rate, sound },
  focusX: 0.5,
  focusY: 0.5,
  ...changes,
})
const CROP = { fit: "crop" }
const line = (clips: readonly ClipInput[], changes: object = {}) =>
  planEdit(clips, { ...CROP, ...changes }, "out").args.join(" ")

describe("the plan of an edit", () => {
  it("cuts before decoding and keeps the size when no shape is asked", () => {
    const { args, seconds } = planEdit([clip({ start: 1.5, end: 5.5 })], CROP, "out")
    expect(seconds).toBe(4)
    expect(args.join(" ")).toContain("-ss 1.5 -t 4 -protocol_whitelist file,pipe")
    expect(args.join(" ")).toContain("crop=w=1280:h=720")
    expect(args.at(-1)).toBe("file:out")
  })

  it("stops at the end of the video and refuses a range outside it", () => {
    expect(planEdit([clip({ start: 6, end: 20 })], CROP, "out").seconds).toBe(2)
    for (const range of [{ start: 9 }, { start: 3, end: 3 }, { start: 5, end: 2 }]) {
      expect(() => planEdit([clip(range)], CROP, "out")).toThrow("que dura 8 s")
    }
  })

  it("joins clips with one size, one frame rate and silence where there is no sound", () => {
    const joined = line([clip(), clip({}, false, "60/1")], { shape: "1:1" })
    expect(joined.match(/crop=w=1080:h=1080/g)).toHaveLength(2)
    expect(joined.match(/fps=60:start_time=0/g)).toHaveLength(2)
    expect(joined.match(/anullsrc/g)).toHaveLength(1)
    expect(joined).toContain("concat=n=2:v=1:a=1")
    expect(line([clip({}, false)])).not.toContain("[a]")
  })

  it("crops around the focus, or keeps the whole video over a blur or a colour", () => {
    expect(line([clip({ focusX: 0.8 })], { shape: "9:16" })).toContain("clip(iw*0.8-ow/2")
    expect(line([clip()], { shape: "9:16", fit: "blur" })).toContain("gblur")
    expect(line([clip()], { shape: "9:16", fit: "#C2410C" })).toContain("color=0xC2410C")
  })

  it("does not join more than ten minutes", () => {
    const long = clip({ source: { ...clip().source, seconds: 400 } })
    expect(() => planEdit([long, long], CROP, "out")).toThrow("10 minutos")
  })
})

describe("the silences of an edit", () => {
  const cuts = [
    { start: 0, end: 0.51 },
    { start: 2.01, end: 4.99 },
  ]

  it("are cut from one decoder, in whole frames and with the same length of sound", () => {
    const { args, seconds, ranges } = planEdit([clip({ cuts })], CROP, "out")
    const text = args.join(" ")
    expect(text.match(/-i file:in\.mp4/g)).toHaveLength(1)
    expect(text).toContain(
      "fps=30/1:start_time=0,select=(between(n\\,15\\,60)+gte(n\\,149)),setpts=N,scale",
    )
    expect(text).toContain("atrim=start_sample=24000:end_sample=97600,asetpts=PTS-STARTPTS")
    expect(text).toContain("atrim=start_sample=238400:end_sample=384000")
    expect(text.match(/afade=t=in/g)).toHaveLength(2)
    expect(text).toContain("concat=n=2:v=0:a=1[a0]")
    expect(seconds).toBeCloseTo(46 / 30 + 8 - 149 / 30)
    expect(ranges).toHaveLength(1)
    expect(ranges[0]?.cuts).toHaveLength(2)
  })

  it("change nothing when there are none", () => {
    expect(line([clip({ cuts: [] })])).toBe(line([clip()]))
    expect(line([clip()])).not.toContain("select=")
  })

  it("leave the music whole and count the seconds that are left for the weight", () => {
    const music = { path: "song.m4a", start: 0, volume: "low" } as const
    const half = [{ start: 4, end: 8 }]
    const text = planEdit([clip({ cuts: half })], CROP, "out", { music }).args.join(" ")
    expect(text).toContain("-stream_loop -1 -ss 0 -t 4 ")
    expect(text).toContain("select=(between(n\\,0\\,119))")
    expect(line([clip({ cuts: half })], { maxMegabytes: 1 })).toContain(
      line([clip({ end: 4 })], { maxMegabytes: 1 }).split(" -c:v ")[1] as string,
    )
  })

  it("keep the words they remove and never leave a clip empty", () => {
    const words = [{ text: "eh", start: 2, end: 3 }]
    const { ranges } = planEdit([clip({ cuts: [{ start: 2, end: 3, words }] })], CROP, "out")
    expect(ranges[0]?.cuts).toEqual([{ start: 2, end: 3, words }])
    const all = [{ start: 0, end: 7.8, words }]
    expect(() => planEdit([clip(), clip({ cuts: all })], CROP, "out")).toThrow("no queda nada")
  })

  it("cut only the picture when the sound is removed", () => {
    const text = line([clip({ cuts })], { sound: "mute" })
    expect(text).toContain("select=")
    expect(text).not.toContain("atrim")
  })

  it("fit in one command of Windows at their limit", () => {
    const long = Array.from({ length: 10 }, (_, at) =>
      clip({
        path: `C:/Users/${"x".repeat(200)}/clip.mp4`,
        source: { index: 0, seconds: 590, color: "c".repeat(130), rate: "30000/1001", sound: true },
        start: 500.123456,
        end: 540.123456,
        cuts: Array.from({ length: MOST_CUTS / 10 }, (_cut, part) => ({
          start: 4 * part + 1.1 + at / 100,
          end: 4 * part + 2.2,
        })),
      }),
    )
    expect(line(long, { shape: "9:16", fit: "blur", sound: "even" }).length).toBeLessThan(31_000)
  })
})

describe("the sound and the subtitles of an edit", () => {
  const music = { path: "song.m4a", start: 2, volume: "low" } as const
  const graph = (
    clips: readonly ClipInput[],
    changes: object,
    extra: Parameters<typeof planEdit>[3],
  ) => planEdit(clips, { ...CROP, ...changes }, "out", extra).args.join(" ")

  it("mutes, evens the volume or leaves the sound alone", () => {
    expect(line([clip()], { sound: "mute" })).not.toContain("[a]")
    expect(line([clip()], { sound: "even" })).toContain("loudnorm=I=-14")
    expect(line([clip()])).not.toContain("loudnorm")
  })

  it("lowers the music under the voice, repeats it and fades it", () => {
    const mixed = graph([clip()], {}, { music })
    expect(mixed).toContain("-stream_loop -1 -ss 2 -t 8")
    expect(mixed).toContain("[1:a:0]")
    expect(mixed).toContain("sidechaincompress")
    expect(mixed).toContain("afade=t=out:st=7:d=1")
    for (const alone of [
      graph([clip()], { sound: "mute" }, { music }),
      graph([clip({}, false)], {}, { music }),
    ]) {
      expect(alone).toContain("[a]")
      expect(alone).not.toContain("sidechaincompress")
    }
  })

  it("draws the subtitles once, over the joined video", () => {
    const drawn = graph([clip(), clip()], { shape: "9:16" }, { subtitles: true })
    expect(drawn.match(/ass=filename=subtitles\.ass:fontsdir=fonts/g)).toHaveLength(1)
    expect(drawn.indexOf("ass=")).toBeGreaterThan(drawn.indexOf("concat="))
    expect(line([clip()])).not.toContain("ass=")
  })
})

describe("the clips and the sound of a created video", () => {
  const clipLine = (changes: Partial<ClipInput>) =>
    clipArgs(clip(changes), { start: 2, seconds: 3 }, "out").join(" ")

  it("cuts a clip, makes it no larger than the frame needs and never enlarges it", () => {
    const video = clip().video
    const phone = clipLine({ video: { ...video, width: 2160, height: 3840 } })
    expect(phone).toContain("-ss 2 -t 3")
    expect(phone).toContain("scale=w=1080:h=1920")
    expect(phone).toContain("fps=30")
    expect(clipLine({})).toContain("scale=w=1280:h=720")
    expect(clipLine({ source: { ...clip().source, color: "tonemap=hable" } })).toContain("tonemap")
  })

  it("puts each voice in its place and lowers the music under it", () => {
    const voice = { path: "a.mp4", at: 1.5, start: 2, seconds: 3, gain: 4 }
    const music = { path: "song.m4a", start: 0, volume: "medium" } as const
    const both = mixArgs([voice], music, 10).join(" ")
    expect(both).toContain("volume=4.0dB")
    expect(both).toContain("adelay=1500")
    expect(both).toContain("sidechaincompress")
    expect(both).toContain("afade=t=out:st=9:d=1")
    expect(both).toContain("[1:a:0]")
    expect(mixArgs([voice], undefined, 10).join(" ")).not.toContain("[1:a:0]")
    expect(mixArgs([], music, 10).join(" ")).toContain("[0:a:0]")
  })

  it("corrects the volume with the last measure and leaves silence alone", () => {
    expect(gainOf("lavfi.r128.I=-40.0\nlavfi.r128.I=-20.5")).toBe(6.5)
    expect(gainOf("lavfi.r128.I=-45.0")).toBe(24)
    expect(gainOf("lavfi.r128.I=-70.0")).toBe(0)
    expect(gainOf("")).toBe(0)
  })
})

describe("a weight limit", () => {
  const size = { width: 1920, height: 1080 }

  it("keeps the bits under the limit and makes the picture smaller before ruining it", () => {
    const { video, audio, size: fitted, maxBytes } = fitWeight(size, 30, 30, true, 6)
    expect(maxBytes).toBe(6_000_000)
    expect(((video + audio) * 1000 * 31) / 8).toBeLessThan(maxBytes)
    expect(fitted.width).toBeLessThan(1920)
    expect(fitted.height).toBeGreaterThanOrEqual(360)
    expect(fitWeight(size, 30, 30, true, undefined).size).toEqual(size)
  })

  it("proposes a weight that it then accepts", () => {
    const propose = (sound: boolean, seconds: number) => {
      try {
        fitWeight(size, 60, seconds, sound, 0.1)
      } catch (error) {
        return Number(/razonable es (\d+) MB/.exec((error as Error).message)?.[1])
      }
      return undefined
    }
    for (const seconds of [4, 60, 300]) {
      for (const sound of [true, false]) {
        const megabytes = propose(sound, seconds)
        expect(() => fitWeight(size, 60, seconds, sound, megabytes)).not.toThrow()
      }
    }
  })
})

describe("the frames an agent sees", () => {
  it("are spread over the video or over the part it asks for", () => {
    expect(sheetTimes(9)).toEqual([0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5])
    expect(sheetTimes(9, 0, 4.5).at(-1)).toBe(4.25)
    expect(() => sheetTimes(9, 9)).toThrow("que dura 9 s")
  })
})

describe("the still parts", () => {
  it("do not count the seconds in which a real clip moves", () => {
    const report = "freeze_start=2\nfreeze_end=4"
    const moving = movingParts(report, { at: 1, seconds: 5 })
    expect(moving).toEqual([
      { start: 1, end: 3 },
      { start: 5, end: 6 },
    ])
    expect(deadParts([{ start: 0, end: 5.8 }], moving)).toEqual([
      { start: 0, end: 1 },
      { start: 3, end: 5 },
    ])
    expect(deadParts([{ start: 0, end: 2 }], [])).toEqual([{ start: 0, end: 2 }])
  })

  it("closes the last part with the video and lets only the closing hold longer", () => {
    const report =
      "lavfi.freezedetect.freeze_start=0\nlavfi.freezedetect.freeze_duration=1.5\nlavfi.freezedetect.freeze_end=1.5\nlavfi.freezedetect.freeze_start=5\n"
    const parts = stillParts(report, 8)
    expect(parts).toEqual([
      { start: 0, end: 1.5 },
      { start: 5, end: 8 },
    ])
    expect(tooStill(parts, 8)).toEqual([])
    const long = [
      { start: 1, end: 2.6 },
      { start: 4.9, end: 8 },
    ]
    expect(tooStill(long, 8)).toEqual(long)
    expect(tooStill(stillParts("lavfi.freezedetect.freeze_start=0", 6), 6)).toHaveLength(1)
  })
})
