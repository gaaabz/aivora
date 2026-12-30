import type {
  InstallablePart,
  MemoryAction,
  MemoryBridge,
  MemoryStatus,
  VideoBridge,
  VideoStatus,
  VideoSuiteAction,
} from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  installParts,
  needsPreparation,
  type PreparePart,
  type PrepareProgress,
  planParts,
} from "../src/media/prepare-parts"
import { PrepareCard, PrepareView, type PrepareViewProps } from "../src/memory/memory-welcome"

const ABSENT: MemoryStatus = { state: "absent", checking: false, downloadBytes: 10_000_000 }
const READY: MemoryStatus = { ...ABSENT, state: "ready", version: "3.8.0" }
const FFMPEG = { name: "FFmpeg", source: "ffmpeg.test", bytes: 30_000_000 }

function part(...downloads: InstallablePart["downloads"]): InstallablePart {
  return { supported: true, install: { state: "absent" }, downloads, installedBytes: 1 }
}

const VIDEO: VideoStatus = {
  ...part({ name: "HyperFrames", source: "registry.npmjs.org", bytes: 60_000_000 }, FFMPEG),
  partial: false,
  browser: part(),
  ffmpeg: part(FFMPEG),
  speech: part({ name: "Voz", source: "speech.test", bytes: 100_000_000 }, FFMPEG),
  jobs: [],
}
const DONE = { install: { state: "installed" } } as const
const ALL: ReadonlySet<PreparePart> = new Set(["memory", "video", "speech"])

function computer(broken: Set<string> = new Set(), first: MemoryStatus = ABSENT) {
  let memory = first
  let video = VIDEO
  const actions: string[] = []
  let onRead = (): void => undefined
  const advance = () => {
    onRead()
    if (memory.state === "working") {
      const { task: _task, percent: _percent, ...rest } = memory
      memory = broken.has("memory")
        ? { ...rest, state: "absent", error: "Sin conexión." }
        : { ...rest, state: "ready", version: "3.8.0" }
    }
    const end = (name: string): InstallablePart["install"] =>
      broken.has(name) ? { state: "failed", message: "Disco lleno." } : { state: "installed" }
    if (video.install.state === "installing") video = { ...video, install: end("video") }
    if (video.speech.install.state === "installing") {
      video = { ...video, speech: { ...video.speech, install: end("speech") } }
    }
  }
  const bridges = {
    memory: {
      memoryStatus: async () => {
        advance()
        return { ok: true, status: memory }
      },
      changeMemory: async (action: MemoryAction) => {
        actions.push(action)
        const { error: _error, ...rest } = memory
        memory = { ...rest, state: "working", task: "install", percent: 50 }
        return { ok: true, status: memory }
      },
    } as unknown as MemoryBridge,
    video: {
      videoStatus: async () => {
        advance()
        return { ok: true, status: video }
      },
      changeVideoSuite: async (action: VideoSuiteAction) => {
        actions.push(action)
        const install = { state: "installing", percent: 50 } as const
        if (action === "install") video = { ...video, install }
        if (action === "install_speech") {
          video = { ...video, speech: { ...video.speech, install } }
        }
        return { ok: true, status: video }
      },
    } satisfies VideoBridge,
  }
  return {
    bridges,
    actions,
    plan: () => planParts(ALL, memory, video),
    whenRead: (work: () => void) => {
      onRead = work
    },
  }
}

const quick = async () => undefined

describe("who sees the first screen", () => {
  const decide = (memory: MemoryStatus, video: VideoStatus = VIDEO) =>
    needsPreparation({
      memory: {
        memoryStatus: async () => ({ ok: true, status: memory }),
      } as unknown as MemoryBridge,
      video: {
        videoStatus: async () => ({ ok: true, status: video }),
        changeVideoSuite: async () => ({ ok: true, status: video }),
      },
    })

  it("asks on a new computer, once the search for Engram ends", async () => {
    expect(await decide(ABSENT)).toBe(true)
    expect(await decide({ ...ABSENT, checking: true })).toBeUndefined()
    expect(await needsPreparation({ memory: undefined, video: undefined })).toBeUndefined()
  })

  it("never asks someone who already answered or installed a part", async () => {
    for (const state of ["declined", "ready", "stopped", "working", "unsupported"] as const) {
      expect(await decide({ ...ABSENT, state })).toBe(false)
    }
    expect(await decide(ABSENT, { ...VIDEO, ...DONE })).toBe(false)
    for (const name of ["browser", "ffmpeg", "speech"] as const) {
      expect(await decide(ABSENT, { ...VIDEO, [name]: { ...VIDEO[name], ...DONE } })).toBe(false)
    }
  })
})

describe("the installation of the selected parts", () => {
  it("counts a shared download once and skips what is ready or unavailable", () => {
    expect(planParts(ALL, ABSENT, VIDEO)).toEqual([
      { part: "memory", bytes: 10_000_000 },
      { part: "video", bytes: 90_000_000 },
      { part: "speech", bytes: 100_000_000 },
    ])
    expect(planParts(new Set(["speech"]), ABSENT, VIDEO)[0]?.bytes).toBe(130_000_000)
    const mac = { ...VIDEO, speech: { ...VIDEO.speech, supported: false } }
    expect(planParts(ALL, READY, mac).map((planned) => planned.part)).toEqual(["video"])
    const own = { ...ABSENT, engram: { version: "3.8.0", usable: true } }
    expect(planParts(new Set(["memory"]), own, VIDEO)).toEqual([{ part: "memory", bytes: 0 }])
  })

  it("installs one after another with one progress that never goes back", async () => {
    const { bridges, actions, plan } = computer()
    const seen: PrepareProgress[] = []
    const failures = await installParts(plan(), {
      ...bridges,
      signal: new AbortController().signal,
      report: (progress) => seen.push(progress),
      wait: quick,
    })
    expect(failures).toEqual({})
    expect(actions).toEqual(["install", "install", "install_speech"])
    expect(seen).toEqual([
      { part: "memory", percent: 0 },
      { part: "memory", percent: 2 },
      { part: "video", percent: 5 },
      { part: "video", percent: 27 },
      { part: "speech", percent: 50 },
      { part: "speech", percent: 75 },
    ])
  })

  it.each(["memory", "video"] as const)(
    "goes on when %s fails and retries only that part",
    async (name) => {
      const broken = new Set<string>([name])
      const { bridges, actions, plan } = computer(broken)
      const run = {
        ...bridges,
        signal: new AbortController().signal,
        report: () => undefined,
        wait: quick,
      }
      expect(await installParts(plan(), run)).toEqual({
        [name]: name === "memory" ? "Sin conexión." : "Disco lleno.",
      })
      expect(actions).toHaveLength(3)
      expect(plan().map((planned) => planned.part)).toEqual([name])
      broken.clear()
      actions.length = 0
      expect(await installParts(plan(), run)).toEqual({})
      expect(actions).toEqual(["install"])
      expect(plan()).toEqual([])
    },
  )

  it("cancels the part that runs and starts no other", async () => {
    const { bridges, actions, plan, whenRead } = computer()
    const stop = new AbortController()
    const failures = await installParts(plan(), {
      ...bridges,
      signal: stop.signal,
      report: ({ part: current, percent }) => {
        if (current === "video" && percent > 5) whenRead(() => stop.abort())
      },
      wait: quick,
    })
    expect(failures).toEqual({})
    expect(actions).toEqual(["install", "install", "cancel"])
  })

  it("reports a bridge that does not answer", async () => {
    const failures = await installParts([{ part: "memory", bytes: 1 }], {
      memory: undefined,
      video: undefined,
      signal: new AbortController().signal,
      report: () => undefined,
      wait: quick,
    })
    expect(failures.memory).toContain("no puede consultar la memoria")
  })
})

describe("the screen that prepares Aivora", () => {
  const draw = (changes: Partial<PrepareViewProps> = {}) =>
    renderToStaticMarkup(
      createElement(PrepareView, {
        memory: ABSENT,
        video: VIDEO,
        selected: new Set<PreparePart>(["memory", "video"]),
        progress: undefined,
        failures: {},
        ran: false,
        onToggle: () => undefined,
        onSearch: () => undefined,
        onStart: () => undefined,
        onHide: () => undefined,
        onClose: () => undefined,
        ...changes,
      }),
    )

  it("lists the three parts with their sizes and leaves the subtitles out", () => {
    const html = draw()
    for (const text of [
      "Memoria",
      "Imágenes y vídeos",
      "Subtítulos (opcional)",
      "10 MB",
      "90 MB",
      "Instalar (100 MB)",
      "Ahora no",
    ]) {
      expect(html).toContain(text)
    }
    expect(html.match(/aria-checked="true"/g)).toHaveLength(2)
    expect(html.match(/aria-checked="false"/g)).toHaveLength(1)
  })

  it("keeps names and origins under the details", () => {
    const visible = draw().replace(/<details.*?<\/details>/g, "")
    for (const name of ["Engram", "HyperFrames", "npm", "GitHub", "FFmpeg"]) {
      expect(draw()).toContain(name)
      expect(visible).not.toContain(name)
    }
  })

  it.each([
    [
      { version: "3.7.0", usable: false, required: "3.8.0" },
      "Tienes Engram 3.7.0 y Aivora necesita la 3.8.0 o posterior. Aivora instalará su propia copia; la tuya no cambia.",
    ],
    [{ usable: false }, "Tienes Engram, pero no se pudo leer su versión."],
    [{ version: "3.9.0", usable: false }, "Tu Engram 3.9.0 no funcionó con Aivora."],
  ])("gives the reason for %o", (engram, reason) => {
    const html = draw({ memory: { ...ABSENT, engram } })
    expect(html.replace(/<details.*?<\/details>/g, "")).toContain(reason)
    expect(html.match(/Buscar de nuevo/g)).toHaveLength(1)
  })

  it("downloads nothing for a valid Engram", () => {
    const html = draw({ memory: { ...ABSENT, engram: { version: "3.8.0", usable: true } } })
    expect(html).toContain("sin descarga")
    expect(html).toContain("Instalar (90 MB)")
    expect(html).toContain("Buscar de nuevo")
  })

  it("lets the person go on or stop while it installs", () => {
    const html = draw({ progress: { part: "video", percent: 27 }, memory: READY })
    for (const text of ["27 %", "Listo", "Instalando…", "Seguir usando Aivora", "Ahora no"]) {
      expect(html).toContain(text)
    }
    const card = (progress: PrepareProgress | undefined, failed: boolean) =>
      renderToStaticMarkup(
        createElement(PrepareCard, { progress, failed, onShow: () => undefined }),
      )
    expect(card({ part: "video", percent: 27 }, false)).toContain("27 %")
    expect(card(undefined, true)).toContain("Algo no se pudo instalar")
    expect(card(undefined, false)).toContain("Aivora está lista")
  })

  it("offers to try again after a failure and to begin at the end", () => {
    const failed = draw({ memory: READY, failures: { video: "Disco lleno." }, ran: true })
    for (const text of ["Disco lleno.", "Reintentar", "Ahora no"]) expect(failed).toContain(text)
    const done = draw({ memory: READY, video: { ...VIDEO, ...DONE }, ran: true })
    expect(done).toContain("Empezar")
    expect(done).not.toContain("Ahora no")
  })

  it("explains a part that this computer cannot use", () => {
    const html = draw({ video: { ...VIDEO, speech: { ...VIDEO.speech, supported: false } } })
    expect(html).toContain("No disponible en este equipo")
  })
})
