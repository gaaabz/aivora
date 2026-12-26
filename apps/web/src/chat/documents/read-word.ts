import { DOCUMENT_LIMITS } from "@aivora/contracts"

import { DocumentError, type Report } from "./document-messages"
import { redrawPicture } from "./picture"
import { headingsOf, type Relation, relationsOf, wordText } from "./word-xml"
import { Zip } from "./zip"

const MEGABYTE = 1024 * 1024
const XML_BYTES = 20 * MEGABYTE
const PICTURE_BYTES = 30 * MEGABYTE
const OLD_FILE = [0xd0, 0xcf, 0x11, 0xe0]
const LOCKED_MARK = "EncryptedPackage"

function relationsPart(part: string): string {
  const steps = part.split("/")
  const name = steps.pop() ?? ""
  return [...steps, "_rels", `${name}.rels`].join("/")
}

function refuseOldFile(bytes: Uint8Array): void {
  if (!OLD_FILE.every((byte, index) => bytes[index] === byte)) return
  const locked = new TextDecoder("utf-16le").decode(bytes).includes(LOCKED_MARK)
  throw new DocumentError(locked ? "locked" : "old_word")
}

export async function readWord(
  bytes: Uint8Array<ArrayBuffer>,
  report: Report,
  redraw: (bytes: Uint8Array<ArrayBuffer>) => Promise<Blob | undefined> = redrawPicture,
): Promise<void> {
  refuseOldFile(bytes)
  const zip = new Zip(bytes)
  const xmlOf = async (part: string): Promise<string> =>
    new TextDecoder().decode((await zip.read(part, XML_BYTES)) ?? new Uint8Array())
  const relationsFor = async (part: string): Promise<ReadonlyMap<string, Relation>> =>
    relationsOf(await xmlOf(relationsPart(part)), part)
  const partsOf = (relations: ReadonlyMap<string, Relation>, type: string): readonly string[] => [
    ...new Set([...relations.values()].filter((one) => one.type === type).map(({ part }) => part)),
  ]

  const [body] = partsOf(await relationsFor(""), "officeDocument")
  if (body === undefined || !zip.has(body)) throw new DocumentError("damaged")
  const relations = await relationsFor(body)
  const [styles] = partsOf(relations, "styles")
  const headings = headingsOf(styles === undefined ? "" : await xmlOf(styles))
  const pictures = new Map<string, string>()
  const textOf = async (part: string, own: ReadonlyMap<string, Relation>): Promise<string> =>
    wordText(await xmlOf(part), {
      headings,
      pictureLabel: (id) => {
        const found = own.get(id)?.part
        if (found === undefined || !zip.has(found)) return undefined
        const label = pictures.get(found) ?? `Imagen ${pictures.size + 1}`
        pictures.set(found, label)
        return label
      },
    })

  const sections = [await textOf(body, relations)]
  for (const [type, title] of [
    ["header", "Encabezado de página"],
    ["footer", "Pie de página"],
  ] as const) {
    const texts = new Set<string>()
    for (const part of partsOf(relations, type)) {
      texts.add(await textOf(part, await relationsFor(part)))
    }
    texts.delete("")
    if (texts.size > 0) sections.push(`--- ${title} ---\n${[...texts].join("\n")}`)
  }
  const text = sections.filter((section) => section !== "").join("\n\n")
  if (text === "") throw new DocumentError("empty")
  report({ type: "text", text })

  if (pictures.size > DOCUMENT_LIMITS.pictures) {
    report({
      type: "cut",
      text: `Solo se ven las ${DOCUMENT_LIMITS.pictures} primeras imágenes de ${pictures.size}.`,
    })
  }
  const unread: string[] = []
  for (const [part, name] of [...pictures].slice(0, DOCUMENT_LIMITS.pictures)) {
    const packed = await zip.read(part, PICTURE_BYTES).catch(() => undefined)
    const blob = packed === undefined ? undefined : await redraw(packed)
    if (blob === undefined) unread.push(name)
    else report({ type: "picture", name, blob })
  }
  if (unread.length > 0) {
    report({ type: "cut", text: `No se pudieron abrir estas imágenes: ${unread.join(", ")}.` })
  }
}
