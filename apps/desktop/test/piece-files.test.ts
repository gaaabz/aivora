import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Piece } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { pieceFiles } from "../src/piece-files.ts"

const PIECE: Piece = {
  id: "p",
  loteId: "l",
  clientId: "c",
  revision: 3,
  status: "scheduled",
  network: "instagram",
  format: "carousel",
  text: "Hola",
  hashtags: [],
  media: [
    { id: "img-1", type: "image", mime: "image/png", width: 1080, height: 1080 },
    {
      id: "vid-1",
      type: "video",
      mime: "video/mp4",
      width: 1080,
      height: 1080,
      durationMs: 1000,
      versions: [{ id: "old", type: "image", mime: "image/png", width: 1, height: 1 }],
    },
  ],
  schedule: { date: "2026-12-31", time: "09:30", timeZone: "America/Lima" },
}

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-piece-files-"))
  mkdirSync(join(dir, "media", "c"), { recursive: true })
  writeFileSync(join(dir, "media", "c", "img-1.png"), "")
  writeFileSync(join(dir, "media", "c", "vid-1.mp4"), "")
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function filesOf(piece: Piece, clientId = "c", revision = 3): Promise<readonly string[]> {
  const list = async () => ({ ok: true, lotes: [], pieces: [piece] }) as const
  return pieceFiles(dir, { list }, clientId, { pieceId: "p", revision })
}

describe("the files of a piece", () => {
  it("are the current images and videos of that revision, in order", async () => {
    expect(await filesOf(PIECE)).toEqual([
      join(dir, "media", "c", "img-1.png"),
      join(dir, "media", "c", "vid-1.mp4"),
    ])
  })

  it("are none for another client, revision or status, or when one is missing", async () => {
    expect(await filesOf(PIECE, "d")).toEqual([])
    expect(await filesOf(PIECE, "c", 2)).toEqual([])
    expect(await filesOf({ ...PIECE, status: "draft" })).toEqual([])
    rmSync(join(dir, "media", "c", "vid-1.mp4"))
    expect(await filesOf(PIECE)).toEqual([])
  })
})
