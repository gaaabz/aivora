import { deflateRawSync } from "node:zlib"
import { DOCUMENT_LIMITS, PDF_TYPE, WORD_TYPE } from "@aivora/contracts"
import { describe, expect, it, vi } from "vitest"

import { isNativePdf, picturesOf, toPromptAttachments } from "../src/chat/attachments"
import { documentProblem, withDocuments } from "../src/chat/documents/chat-documents"
import type { DocumentMessage } from "../src/chat/documents/document-messages"
import { type DocumentWorker, readDocument } from "../src/chat/documents/read-document"
import { readWord } from "../src/chat/documents/read-word"
import { plainXml } from "../src/chat/documents/word-xml"
import { Zip } from "../src/chat/documents/zip"

const RELATION = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/"

function zipOf(files: Readonly<Record<string, string | Buffer>>, flags = 0) {
  const locals: Buffer[] = []
  const entries: Buffer[] = []
  let at = 0
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    const packed = deflateRawSync(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(flags, 8)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt32LE(packed.length, 20)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(at, 42)
    locals.push(local, Buffer.from(name), packed)
    entries.push(entry, Buffer.from(name))
    at += 30 + name.length + packed.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(at, 16)
  return new Uint8Array(Buffer.concat([...locals, ...entries, end]))
}

function relations(...entries: readonly (readonly [string, string, string, string?])[]): string {
  const all = entries.map(
    ([id, type, target, mode = "Internal"]) =>
      `<Relationship Id="${id}" Type="${RELATION}${type}" Target="${target}" TargetMode="${mode}"/>`,
  )
  return `<Relationships>${all.join("")}</Relationships>`
}

function wordOf(body: string, more: Readonly<Record<string, string | Buffer>> = {}) {
  return zipOf({
    "_rels/.rels": relations(["r", "officeDocument", "word/document.xml"]),
    "word/document.xml": `<w:document><w:body>${body}</w:body></w:document>`,
    ...more,
  })
}

function paragraph(text: string, style = ""): string {
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
}

async function read(bytes: Uint8Array<ArrayBuffer>, redraw = async () => new Blob(["x"])) {
  const messages: DocumentMessage[] = []
  await readWord(bytes, (message) => messages.push(message), redraw)
  return messages
}

describe("a Word document", () => {
  it("gives its headings, tables, lists and pictures in order", async () => {
    const messages = await read(
      wordOf(
        [
          paragraph("Colores &amp; letras", "Ttulo1"),
          `<w:tbl><w:tr><w:tc>${paragraph("Azul")}</w:tc><w:tc>${paragraph("#1B1B3A")}</w:tc></w:tr></w:tbl>`,
          `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>De tú</w:t></w:r></w:p>`,
          `<w:p><w:r><a:blip r:embed="i"/></w:r></w:p>`,
        ].join(""),
        {
          "word/_rels/document.xml.rels": relations(
            ["s", "styles", "styles.xml"],
            ["i", "image", "media/logo.png"],
          ),
          "word/styles.xml": `<w:style w:styleId="Ttulo1"><w:name w:val="heading 1"/></w:style>`,
          "word/media/logo.png": "png",
        },
      ),
    )
    expect(messages[0]).toEqual({
      type: "text",
      text: "# Colores & letras\nAzul  |  #1B1B3A  |\n- De tú\n[Imagen 1]",
    })
    expect(messages[1]).toMatchObject({ type: "picture", name: "Imagen 1" })
  })

  it("never follows an external picture nor a path outside the file", async () => {
    const redraw = vi.fn(async () => new Blob(["x"]))
    const body = `${paragraph("Hola")}<a:blip r:embed="e"/><a:blip r:embed="p"/>`
    const messages = await read(
      wordOf(body, {
        "word/_rels/document.xml.rels": relations(
          ["e", "image", "http://127.0.0.1/a.png", "External"],
          ["p", "image", "../../../../Windows/win.ini"],
        ),
      }),
      redraw,
    )
    expect(messages).toEqual([{ type: "text", text: "Hola" }])
    expect(redraw).not.toHaveBeenCalled()
  })

  it("says which pictures were left out", async () => {
    const count = DOCUMENT_LIMITS.pictures + 2
    const names = Array.from({ length: count }, (_none, index) => `p${index}`)
    const messages = await read(
      wordOf(names.map((name) => `<w:p><a:blip r:embed="${name}"/></w:p>`).join(""), {
        "word/_rels/document.xml.rels": relations(
          ...names.map((name) => [name, "image", `media/${name}.png`] as const),
        ),
        ...Object.fromEntries(names.map((name) => [`word/media/${name}.png`, name])),
      }),
    )
    expect(messages.filter(({ type }) => type === "picture")).toHaveLength(DOCUMENT_LIMITS.pictures)
    expect(messages).toContainEqual({
      type: "cut",
      text: `Solo se ven las ${DOCUMENT_LIMITS.pictures} primeras imágenes de ${count}.`,
    })
  })

  it("does not expand entities declared by the document", () => {
    expect(plainXml("&lol9;&amp;&#65;&#x42;&#x110000;")).toBe("&AB")
  })

  it.each([
    ["empty", wordOf(paragraph(""))],
    ["damaged", wordOf(paragraph("hola")).slice(0, 80)],
    ["locked", zipOf({ a: "b" }, 1)],
    ["old_word", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0])],
    [
      "locked",
      new Uint8Array(
        Buffer.concat([
          Buffer.from([0xd0, 0xcf, 0x11, 0xe0]),
          Buffer.from("EncryptedPackage", "utf16le"),
        ]),
      ),
    ],
  ])("is refused as %s", async (problem, bytes) => {
    await expect(read(bytes)).rejects.toMatchObject({ problem })
  })

  it("stops opening a part that grows past its limit", async () => {
    const zip = new Zip(zipOf({ bomb: Buffer.alloc(4 * 1024 * 1024) }))
    await expect(zip.read("bomb", 1024 * 1024)).rejects.toMatchObject({ problem: "too_dense" })
  })
})

describe("the worker that reads a document", () => {
  function fake(answer: (worker: DocumentWorker) => void) {
    const worker: DocumentWorker = {
      onmessage: null,
      onerror: null,
      terminate: vi.fn(),
      postMessage: () => answer(worker),
    }
    return worker
  }
  const say = (worker: DocumentWorker, data: DocumentMessage) =>
    worker.onmessage?.call(worker as Worker, { data } as MessageEvent)
  const signal = new AbortController().signal

  it("joins the text and tells what was cut", async () => {
    const worker = fake((one) => {
      say(one, { type: "text", text: "a".repeat(DOCUMENT_LIMITS.textLength + 5) })
      say(one, { type: "done" })
    })
    const result = await readDocument("word", new Blob(["x"]), signal, () => worker)
    expect(result).toMatchObject({
      ok: true,
      document: { cut: "El texto es muy largo y falta el final.", pictures: [] },
    })
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it("refuses an empty and a huge file without starting it", async () => {
    const start = vi.fn()
    const huge = { size: DOCUMENT_LIMITS.fileBytes + 1 } as Blob
    expect(await readDocument("pdf", new Blob([]), signal, start)).toEqual({
      ok: false,
      problem: "empty",
    })
    expect(await readDocument("pdf", huge, signal, start)).toEqual({
      ok: false,
      problem: "too_large",
    })
    expect(start).not.toHaveBeenCalled()
  })

  it("is stopped when the person takes the file away", async () => {
    const stop = new AbortController()
    const worker = fake(() => stop.abort())
    await expect(
      readDocument("pdf", new Blob(["x"]), stop.signal, () => worker),
    ).rejects.toBeDefined()
    expect(worker.terminate).toHaveBeenCalledOnce()
  })
})

describe("a document in a message", () => {
  const document = {
    text: "hola",
    pictures: [{ name: "Página 1", mimeType: "image/png" as const, data: "aGk=" }],
  }
  const pdf = { filename: "m.pdf", mediaType: PDF_TYPE, url: "data:application/pdf;base64,aGk=" }
  const word = { filename: "m.docx", mediaType: "", url: "data:;base64,aGk=" }

  it("keeps the original PDF and leaves the Word file at home", () => {
    const files = withDocuments(
      [pdf, word],
      [
        { id: "1", url: pdf.url, document },
        { id: "2", url: word.url, document },
      ],
    )
    expect(toPromptAttachments(files)).toEqual([
      { name: "m.pdf", mimeType: PDF_TYPE, data: "aGk=", document },
      { name: "m.docx", mimeType: WORD_TYPE, data: "", document },
    ])
  })

  it("sends a PDF over 5 MB only as text and pictures", () => {
    const big = { ...pdf, url: `data:application/pdf;base64,${"A".repeat(8 * 1024 * 1024)}` }
    expect(isNativePdf(big)).toBe(false)
    expect(toPromptAttachments([{ ...big, document }])[0]?.data).toBe("")
    expect(() => toPromptAttachments([big])).toThrow("supera el máximo de 5 MB")
  })

  it("offers its pictures as photos of the chat", () => {
    expect(picturesOf({ ...pdf, document })).toEqual([
      { filename: "m.pdf · Página 1", mediaType: "image/png", url: "data:image/png;base64,aGk=" },
    ])
    expect(picturesOf(pdf)).toEqual([])
  })

  it("explains a problem in plain Spanish", () => {
    expect(documentProblem("m.pdf", "locked")).toContain("«m.pdf» tiene contraseña")
  })
})
