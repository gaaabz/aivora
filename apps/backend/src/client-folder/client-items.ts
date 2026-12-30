import { createHash } from "node:crypto"
import { stat } from "node:fs/promises"
import {
  type ImportedFile,
  lacksMedia,
  MEDIA_FILES,
  type MediaMime,
  type MediaTarget,
  type Piece,
} from "@aivora/contracts"
import { findMedia } from "../library/media-files.ts"
import { cleanName } from "./folder-files.ts"

const PIECES = "Piezas"
const VIDEOS = "Vídeos"
const IMAGES = "Imágenes"
const TEXTS = "Textos"

export const SUBFOLDERS = [PIECES, VIDEOS, IMAGES, TEXTS, "Documentos"] as const

const TITLE_LENGTH = 40

const NETWORKS: Readonly<Record<Piece["network"], string>> = {
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  linkedin: "LinkedIn",
}

const FORMATS: Readonly<Record<Piece["format"], string>> = {
  post: "Publicación",
  carousel: "Carrusel",
  story: "Historia",
  video: "Vídeo",
}

export type FolderSource =
  | { readonly text: string }
  | { readonly media: MediaTarget & { readonly mime: MediaMime } }

export interface FolderItem {
  readonly key: string
  readonly version: string
  readonly suffix: string
  readonly extension: string
  readonly source: FolderSource
}

export interface FolderGroup {
  readonly id: string
  readonly parent: string
  readonly hasHome: boolean
  readonly title: string
  readonly date?: string
  readonly items: readonly FolderItem[]
}

function titleOf(text: string, fallback: string): string {
  return cleanName(text.trim().split(/\r?\n/)[0] ?? "", TITLE_LENGTH) || fallback
}

function markdownOf(piece: Piece, title: string): string {
  const { network, format, text, hashtags, schedule } = piece
  const date =
    schedule === undefined
      ? "Sin fecha"
      : `${schedule.date} ${schedule.time} (${schedule.timeZone})`
  const details = [
    `- Red: ${NETWORKS[network]}`,
    `- Formato: ${FORMATS[format]}`,
    `- Fecha: ${date}`,
  ].join("\n")
  const parts = [`# ${title}`, details, text.trim(), hashtags.join(" ")]
  return `${parts.filter((part) => part !== "").join("\n\n")}\n`
}

export function looseTextKey(pieceId: string): string {
  return `${pieceId}/suelto`
}

function mediaItem(
  key: string,
  suffix: string,
  media: MediaTarget & { readonly mime: MediaMime },
): FolderItem {
  const { extension } = MEDIA_FILES[media.mime]
  return { key, version: media.id, suffix, extension, source: { media } }
}

function pieceGroup(piece: Piece): FolderGroup {
  const { id, clientId, media, schedule } = piece
  const title = titleOf(piece.text, `${NETWORKS[piece.network]} ${FORMATS[piece.format]}`)
  const text = markdownOf(piece, title)
  const loose = media.length === 0 && !lacksMedia(piece)
  return {
    id,
    parent: loose ? TEXTS : PIECES,
    hasHome: !loose,
    title,
    ...(schedule === undefined ? {} : { date: schedule.date }),
    items: [
      ...media.map((file, index) =>
        mediaItem(`${id}/${index + 1}`, media.length === 1 ? "" : ` ${index + 1}`, {
          clientId,
          id: file.id,
          mime: file.mime,
        }),
      ),
      {
        key: loose ? looseTextKey(id) : `${id}/texto`,
        version: createHash("sha256").update(text).digest("hex"),
        suffix: "",
        extension: "md",
        source: { text },
      },
    ],
  }
}

function libraryGroup({ clientId, name, file, from, madeWithAi }: ImportedFile): FolderGroup[] {
  if (file.type === "audio" || (from === undefined && madeWithAi !== true)) return []
  const { id, mime } = file
  return [
    {
      id: `biblioteca/${id}`,
      parent: file.type === "video" ? VIDEOS : IMAGES,
      hasHome: false,
      title: titleOf(name, FORMATS.video),
      items: [mediaItem(`biblioteca/${id}`, "", { clientId, id, mime })],
    },
  ]
}

export function clientGroups(
  pieces: readonly Piece[],
  files: readonly ImportedFile[],
): readonly FolderGroup[] {
  return [...pieces.map(pieceGroup), ...files.flatMap(libraryGroup)]
}

function dayOf(moment: number): string {
  return new Intl.DateTimeFormat("sv-SE").format(moment)
}

export async function groupName(dir: string, group: FolderGroup): Promise<string> {
  let day = group.date
  for (const { source } of group.items) {
    if (day !== undefined || !("media" in source)) continue
    const found = await findMedia(dir, source.media)
    if (found !== undefined) day = dayOf((await stat(found.path)).mtimeMs)
  }
  return `${day ?? dayOf(Date.now())} ${group.title}`
}
