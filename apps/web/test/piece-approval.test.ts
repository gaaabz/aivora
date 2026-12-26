import type { Piece } from "@aivora/contracts"
import { describe, expect, it } from "vitest"

import { approvalLabel, approvedLabel } from "../src/lotes/piece-approval"
import { piece } from "./lotes-fixture"

const IMAGE = { id: "i1", type: "image", mime: "image/png", width: 1080, height: 1350 } as const
const VIDEO = { ...IMAGE, type: "video", mime: "video/mp4", durationMs: 6000 } as const

describe("what the approval button asks for", () => {
  const cases: readonly [string | undefined, Partial<Piece>][] = [
    ["Aprobar texto", {}],
    [undefined, { approvedParts: ["text"] }],
    ["Aprobar", { media: [IMAGE] }],
    ["Aprobar gráfica", { media: [IMAGE], approvedParts: ["text"] }],
    ["Aprobar vídeo", { media: [VIDEO], approvedParts: ["text"] }],
    ["Aprobar texto", { media: [IMAGE], approvedParts: ["media"] }],
    ["Aprobar fecha", { media: [IMAGE], approvedParts: ["text", "media"] }],
    ["Confirmar", { media: [IMAGE], approvedParts: ["text", "media"], schedule: undefined }],
    ["Confirmar", { media: [IMAGE], status: "failed" }],
    ["Aprobar", { network: "facebook" }],
    ["Confirmar", { network: "facebook", approvedParts: ["text"] }],
    [undefined, { media: [IMAGE], status: "approved" }],
  ]

  it.each(cases)("is %s for %j", (label, fields) => {
    expect(approvalLabel(piece(fields))).toBe(label)
  })

  it("names what is already approved while the piece waits", () => {
    expect(approvedLabel(piece())).toBeUndefined()
    expect(approvedLabel(piece({ approvedParts: ["text"] }))).toBe("Texto aprobado")
    expect(approvedLabel(piece({ media: [VIDEO], approvedParts: ["text", "media"] }))).toBe(
      "Texto aprobado · Vídeo aprobado",
    )
    expect(approvedLabel(piece({ status: "approved" }))).toBeUndefined()
  })
})
