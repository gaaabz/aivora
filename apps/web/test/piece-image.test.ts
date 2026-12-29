import type {
  DynamicToolItem,
  LotesOutcome,
  PersonLoteCommand,
  PieceMedia,
} from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

import { mediaBadge, PieceMediaFrame } from "../src/chat/piece-media"
import { editStep, imageStep, videoStep } from "../src/chat/provider-rows"
import { ImageVersions } from "../src/media/piece-image"
import {
  loadImage,
  NO_MEDIA_BRIDGE_MESSAGE,
  readMediaBridge,
  restoreVersion,
} from "../src/media/piece-image-model"
import { piece } from "./lotes-fixture"

const OLD = { id: "old", type: "image", mime: "image/png", width: 1080, height: 1350 } as const
const IMAGE: PieceMedia = { ...OLD, id: "new", versions: [OLD] }
const TARGET = { clientId: "ca", id: "new", mime: "image/png" } as const

afterEach(() => {
  vi.restoreAllMocks()
})

describe("the image of a piece", () => {
  it("opens the bytes of the desktop bridge as a blob", async () => {
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:one")
    const readMedia = vi.fn(async () => ({
      ok: true as const,
      mime: "image/png" as const,
      data: new Uint8Array([1]),
    }))
    expect(await loadImage({ readMedia }, TARGET)).toEqual({ status: "ready", src: "blob:one" })
    expect(readMedia).toHaveBeenCalledWith(TARGET)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ type: "image/png" }))
  })

  it("opens an address instead of the bytes when the bridge gives one", async () => {
    const create = vi.spyOn(URL, "createObjectURL")
    const readMedia = vi.fn()
    const src = "https://pc.example.ts.net:8444/media?ticket=one"
    const video = { ...TARGET, mime: "video/mp4" } as const
    for (const target of [TARGET, video]) {
      expect(await loadImage({ readMedia, mediaUrl: async () => src }, target)).toEqual({
        status: "ready",
        src,
      })
    }
    expect(readMedia).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it("says why it cannot open one", async () => {
    expect(readMediaBridge({})).toBeUndefined()
    expect(await loadImage(undefined, TARGET)).toEqual({
      status: "error",
      message: NO_MEDIA_BRIDGE_MESSAGE,
    })
    const refusal = { code: "unknown_media" as const, message: "No está." }
    expect(await loadImage({ readMedia: async () => ({ ok: false, refusal }) }, TARGET)).toEqual({
      status: "error",
      message: "No está.",
    })
  })

  it("draws the images and offers the earlier versions", () => {
    const withImage = piece({ media: [IMAGE], status: "approved" })
    expect(renderToStaticMarkup(createElement(PieceMediaFrame, { piece: withImage }))).toContain(
      "Cargando imagen…",
    )
    expect(renderToStaticMarkup(createElement(PieceMediaFrame, { piece: piece() }))).toContain(
      "Sin imagen todavía",
    )
    const versions = renderToStaticMarkup(createElement(ImageVersions, { piece: withImage }))
    expect(versions).toContain("Usar esta")
    expect(versions).toContain("vuelve a borrador")
    const published = piece({ media: [IMAGE], status: "published" })
    expect(renderToStaticMarkup(createElement(ImageVersions, { piece: published }))).toBe("")
  })

  it("treats a video as one more file of the piece, with its versions", () => {
    const old = {
      id: "old",
      type: "video",
      mime: "video/mp4",
      width: 1080,
      height: 1920,
      durationMs: 6000,
    } as const
    const target = piece({ format: "video", media: [{ ...old, id: "new", versions: [old] }] })
    expect(renderToStaticMarkup(createElement(PieceMediaFrame, { piece: target }))).toContain(
      "Cargando vídeo…",
    )
    expect(renderToStaticMarkup(createElement(ImageVersions, { piece: target }))).toContain(
      "Usar la versión 1",
    )
  })

  it("labels the frame with the ratio, the slides and the duration", () => {
    expect(mediaBadge(OLD, 1)).toBe("4:5")
    expect(mediaBadge(OLD, 3)).toBe("4:5 · 3")
    const clip = { ...OLD, type: "video", mime: "video/mp4", height: 1920 } as const
    expect(mediaBadge({ ...clip, durationMs: 15_000 }, 1)).toBe("9:16 · 0:15")
  })

  it("restores a version on the revision that is open and keeps the other", async () => {
    const commands: PersonLoteCommand[] = []
    const target = piece({ media: [IMAGE], revision: 4 })
    const change = async (command: PersonLoteCommand): Promise<LotesOutcome> => {
      commands.push(command)
      return { ok: false, refusal: { code: "stale_revision", message: "Cambió." } }
    }
    expect(await restoreVersion(change, target, "new", OLD)).toBe("Cambió.")
    const { versions: _versions, ...current } = IMAGE
    expect(commands).toMatchObject([
      {
        kind: "edit",
        revision: 4,
        content: { text: target.text, media: [{ ...OLD, versions: [current] }] },
      },
    ])
  })
})

describe("the image step of the chat", () => {
  const step = (status: DynamicToolItem["status"], output?: unknown) =>
    imageStep({ status, output } as DynamicToolItem)
  const failure = JSON.stringify({ error: "no_quota", message: "Sin cupo." })

  it("shows the progress, the end and the reason of a failure", () => {
    expect(step("running").name).toBe("Generando imagen")
    const design = { status: "running", output: undefined } as DynamicToolItem
    expect(imageStep(design, "Diseñando imagen").name).toBe("Diseñando imagen")
    expect(step("cancelled").name).toBe("Imagen cancelada")
    expect(step("completed", '{"imageId":"a"}').name).toBe("Imagen creada")
    const failed = { name: "No se creó la imagen", detail: "Sin cupo." }
    expect(step("failed", failure)).toEqual(failed)
    expect(step("completed", [{ type: "inputText", text: failure }])).toEqual(failed)
    expect(step("failed", "sin formato")).toEqual({ ...failed, detail: "" })
  })
})

describe("the edit step of the chat", () => {
  const step = (status: DynamicToolItem["status"], output?: unknown) =>
    editStep({ status, output, input: { clips: [{ videoId: "v1" }] } } as DynamicToolItem)

  it("follows the first video while it runs and says why it failed", () => {
    expect(step("running")).toEqual({ name: "Editando vídeo", detail: "", videoTarget: "v1" })
    expect(step("cancelled")).toEqual({ name: "Edición cancelada", detail: "" })
    expect(step("completed", '{"videoId":"a"}')).toEqual({ name: "Vídeo editado", detail: "" })
    expect(step("failed", '{"error":"x","message":"Falta instalar FFmpeg."}')).toEqual({
      name: "No se editó el vídeo",
      detail: "Falta instalar FFmpeg.",
    })
  })
})

describe("the video step of the chat", () => {
  const step = (status: DynamicToolItem["status"], output?: unknown) =>
    videoStep({ status, output, input: { pieceId: "p1" } } as DynamicToolItem)

  it("follows the job of its piece only while it runs", () => {
    expect(step("running")).toEqual({ name: "Creando vídeo", detail: "", videoTarget: "p1" })
    expect(step("cancelled")).toEqual({ name: "Vídeo cancelado", detail: "" })
    expect(step("completed", '{"videoId":"a"}')).toEqual({ name: "Vídeo creado", detail: "" })
    expect(step("completed", '{"error":"check_failed","message":"Falta algo."}')).toEqual({
      name: "No se creó el vídeo",
      detail: "Falta algo.",
    })
  })
})
