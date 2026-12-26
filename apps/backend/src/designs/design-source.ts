import { rmSync } from "node:fs"
import { join } from "node:path"
import { isMediaId, type MediaTarget, mediaPath } from "@aivora/contracts"
import { isFields } from "../agent-tools/agent-tool.ts"
import { readStored, writeStored } from "../stored-file.ts"
import { VIDEO_LIMITS } from "../videos/composition.ts"

export interface DesignSource {
  readonly html: string
  readonly css: string
  readonly javascript?: string | undefined
  readonly width: number
  readonly height: number
  readonly seconds?: number
  readonly music?:
    | { readonly audioId: string; readonly start: number; readonly volume: string }
    | undefined
}

function sourceFile(root: string, target: Pick<MediaTarget, "clientId" | "id">): string {
  const media = mediaPath({ ...target, mime: "image/png" })
  return join(root, media.replace(/\.png$/, ".source.json"))
}

export function storeDesigned(
  root: string,
  target: MediaTarget,
  data: Uint8Array,
  source: DesignSource,
): boolean {
  const design = sourceFile(root, target)
  const file = join(root, mediaPath(target))
  if (writeStored(design, JSON.stringify(source)) && writeStored(file, data)) return true
  for (const left of [`${design}.tmp`, `${file}.tmp`, design]) rmSync(left, { force: true })
  return false
}

function readMusic(value: unknown): DesignSource["music"] {
  if (!isFields(value)) return undefined
  const { audioId, start, volume } = value
  if (!isMediaId(audioId) || typeof start !== "number" || typeof volume !== "string")
    return undefined
  return { audioId, start, volume }
}

function isMarkup(value: unknown): value is string {
  return typeof value === "string" && value !== "" && value.length <= VIDEO_LIMITS.source
}

export function readDesignSource(
  root: string,
  clientId: string,
  id: string,
): DesignSource | undefined {
  if (!isMediaId(id)) return undefined
  const stored = readStored(sourceFile(root, { clientId, id })) ?? {}
  const { html, css, javascript, width, height, seconds } = stored
  const music = readMusic(stored.music)
  if (!isMarkup(html) || !isMarkup(css)) return undefined
  if (javascript !== undefined && !isMarkup(javascript)) return undefined
  if (typeof width !== "number" || typeof height !== "number") return undefined
  return {
    html,
    css,
    ...(javascript === undefined ? {} : { javascript }),
    width,
    height,
    ...(typeof seconds === "number" ? { seconds } : {}),
    ...(music === undefined ? {} : { music }),
  }
}
