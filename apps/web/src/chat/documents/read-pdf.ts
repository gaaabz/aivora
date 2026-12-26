import { DOCUMENT_LIMITS } from "@aivora/contracts"
import jbig2 from "pdfjs-dist/wasm/jbig2.wasm?url"
import openjpeg from "pdfjs-dist/wasm/openjpeg.wasm?url"
import qcms from "pdfjs-dist/wasm/qcms_bg.wasm?url"
import {
  GlobalWorkerOptions,
  getDocument,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from "../../../../../node_modules/pdfjs-dist/legacy/build/pdf.mjs"

import { DocumentError, IMAGE_SKIPPED, type Report, TOO_MUCH_MEMORY } from "./document-messages"
import { type Drawing, drawingOf, encodePicture, isBlank, PICTURE_SIDE } from "./picture"

const MAX_PAGES = 300
const MAX_SCALE = 3
const MAX_IMAGE_PIXELS = 25_000_000
const MAX_CANVAS_BYTES = 100_000_000
const DECODERS: Readonly<Record<string, string>> = {
  "jbig2.wasm": jbig2,
  "openjpeg.wasm": openjpeg,
  "qcms_bg.wasm": qcms,
}

class CanvasFactory {
  create(width: number, height: number) {
    const canvas = new OffscreenCanvas(width, height)
    return { canvas, context: canvas.getContext("2d", { willReadFrequently: true }) }
  }

  reset({ canvas }: Partial<Drawing>, width: number, height: number): void {
    if (canvas !== undefined) Object.assign(canvas, { width, height })
  }

  destroy({ canvas }: Partial<Drawing>): void {
    if (canvas !== undefined) Object.assign(canvas, { width: 0, height: 0 })
  }

  getNoAlphaContext(canvas: OffscreenCanvas) {
    return canvas.getContext("2d", { alpha: false, willReadFrequently: true })
  }
}

const noFilter = (): string => "none"

class FilterFactory {
  addFilter = noFilter
  addHCMFilter = noFilter
  addAlphaFilter = noFilter
  addLuminosityFilter = noFilter
  addKnockoutFilter = noFilter
  addHighlightHCMFilter = noFilter
  addSelectionHCMFilter = noFilter
  addSelectionFilter = noFilter
  createSelectionStyle = () => null
  destroy = () => undefined
}

class DecoderFactory {
  async fetch({ filename }: { readonly filename: string }): Promise<Uint8Array> {
    const url = DECODERS[filename]
    if (url === undefined) throw new Error(`${filename} is not included`)
    return new Uint8Array(await (await fetch(url)).arrayBuffer())
  }
}

async function open(data: Uint8Array, onSkipped: () => void): Promise<PDFDocumentProxy> {
  const core = new Worker(new URL("./pdf-core-worker.ts", import.meta.url), { type: "module" })
  core.addEventListener("message", ({ data }) => {
    if (data === IMAGE_SKIPPED) onSkipped()
  })
  GlobalWorkerOptions.workerPort = core
  try {
    return await getDocument({
      data,
      CanvasFactory,
      FilterFactory,
      BinaryDataFactory: DecoderFactory,
      ownerDocument: { fonts: (globalThis as unknown as { fonts: FontFaceSet }).fonts },
      useSystemFonts: true,
      useWorkerFetch: false,
      maxImageSize: MAX_IMAGE_PIXELS,
      canvasMaxAreaInBytes: MAX_CANVAS_BYTES,
    } as unknown as Parameters<typeof getDocument>[0]).promise
  } catch (error) {
    const locked = error instanceof Error && error.name === "PasswordException"
    throw new DocumentError(locked ? "locked" : "damaged")
  }
}

async function textOf(page: PDFPageProxy): Promise<string> {
  const { items } = await page.getTextContent()
  return items
    .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
    .join("")
    .trim()
}

async function draw(page: PDFPageProxy): Promise<Drawing> {
  const { width, height } = page.getViewport({ scale: 1 })
  const scale = Math.min(MAX_SCALE, PICTURE_SIDE / Math.max(width, height))
  const drawing = drawingOf(width * scale, height * scale)
  await page.render({
    canvas: drawing.canvas as unknown as HTMLCanvasElement,
    canvasContext: drawing.context as unknown as CanvasRenderingContext2D,
    viewport: page.getViewport({ scale }),
  }).promise
  return drawing
}

export async function readPdf(bytes: Uint8Array, report: Report): Promise<void> {
  let skipped = false
  const file = await open(bytes, () => {
    skipped = true
  })
  const pages = Math.min(file.numPages, MAX_PAGES)
  if (file.numPages > MAX_PAGES) {
    report({
      type: "cut",
      text: `Solo se leyeron las ${MAX_PAGES} primeras páginas de ${file.numPages}.`,
    })
  }
  if (pages > DOCUMENT_LIMITS.pictures) {
    report({
      type: "cut",
      text: `Solo se ven las ${DOCUMENT_LIMITS.pictures} primeras páginas de ${file.numPages}; de las demás solo se lee el texto.`,
    })
  }
  const failed: number[] = []
  let length = 0
  let found = false
  for (let number = 1; number <= pages && length <= DOCUMENT_LIMITS.textLength; number += 1) {
    try {
      const page = await file.getPage(number)
      const text = await textOf(page)
      if (text !== "") {
        const section = `--- Página ${number} ---\n${text}\n\n`
        length += section.length
        found = true
        report({ type: "text", text: section })
      }
      if (number <= DOCUMENT_LIMITS.pictures) {
        const drawing = await draw(page)
        if (text !== "" || !isBlank(drawing)) {
          found = true
          report({ type: "picture", name: `Página ${number}`, blob: await encodePicture(drawing) })
        }
      }
      page.cleanup()
    } catch (error) {
      skipped ||= String(error).includes(TOO_MUCH_MEMORY)
      failed.push(number)
    }
  }
  if (skipped && !found) throw new DocumentError("too_dense")
  if (failed.length === pages) throw new DocumentError("damaged")
  if (!found) throw new DocumentError("empty")
  if (skipped) report({ type: "cut", text: "Falta alguna imagen demasiado grande o dañada." })
  if (failed.length > 0) {
    report({
      type: "cut",
      text: `No se pudieron leer enteras estas páginas: ${failed.join(", ")}.`,
    })
  }
}
