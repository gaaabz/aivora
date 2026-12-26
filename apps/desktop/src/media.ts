import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { type MediaOutcome, mediaPath, parseMediaTarget } from "@aivora/contracts"

export async function readMedia(dataDir: string, input: unknown): Promise<MediaOutcome> {
  const target = parseMediaTarget(input)
  if (target === undefined) {
    return {
      ok: false,
      refusal: { code: "malformed_request", message: "Este archivo no se puede abrir." },
    }
  }
  try {
    const data = new Uint8Array(await readFile(join(dataDir, mediaPath(target))))
    return { ok: true, mime: target.mime, data }
  } catch {
    return {
      ok: false,
      refusal: { code: "unknown_media", message: "No se encontró el archivo en el disco." },
    }
  }
}
