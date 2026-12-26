import type { TurnItem } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { LiveVideoCard, withVideoRows } from "../src/chat/live-video"
import type { ProviderRow, ProviderVideoRow } from "../src/chat/model/rows"
import { importedLabel, sourcesLabel } from "../src/graficas/library-model"

const OUTPUT = JSON.stringify({
  videoId: "new",
  name: "Reel",
  size: "1080x1920",
  seconds: 4,
  megabytes: 1.5,
})
const item = (id: string, status: string, output: unknown = OUTPUT) =>
  ({
    id,
    type: "dynamic_tool",
    name: "mcp__aivora_app__edit_video",
    status,
    output,
  }) as unknown as TurnItem
const group = (...ids: string[]) =>
  ({
    kind: "provider-work-group",
    id: `g-${ids[0]}`,
    entries: ids.map((id) => ({ id })),
  }) as unknown as ProviderRow

describe("the edited videos of the chat", () => {
  it("shows each new video after its group and opens only the last one", () => {
    const rows = [group("a", "b"), group("c", "d")]
    const items = [
      item("a", "completed"),
      item("b", "failed"),
      item("c", "completed", [{ type: "inputText", text: OUTPUT }]),
      item("d", "completed", '{"error":"x","message":"No."}'),
    ]
    const shown = withVideoRows(rows, items, "sol")
    expect(shown.map(({ id }) => id)).toEqual(["g-a", "video:a", "g-c", "video:c"])
    expect(shown[1]).toMatchObject({ clientId: "sol", latest: false, name: "Reel" })
    expect(shown[3]).toMatchObject({ latest: true, file: { id: "new", durationMs: 4000 } })
    expect(withVideoRows(rows, items, undefined)).toBe(rows)
    expect(withVideoRows(rows, [], "sol")).toBe(rows)
    const html = renderToStaticMarkup(
      createElement(LiveVideoCard, { row: shown[1] as ProviderVideoRow }),
    )
    expect(html).toContain("0:04 · 1080 × 1920 · 1,5 MB")
    expect(html).toContain("Ver vídeo")
  })

  it("names the originals in the library", () => {
    const file = { id: "new", type: "video", mime: "video/mp4", width: 1, height: 1 } as const
    const from = ["a.mp4", "b.mp4"].map((name) => ({ id: name, name }))
    expect(sourcesLabel(from)).toBe("Hecho a partir de «a.mp4» y «b.mp4».")
    expect(importedLabel({ clientId: "sol", name: "Reel", file, from })).toBe("Editado")
    const photo = { ...file, type: "image", mime: "image/png" } as const
    expect(
      importedLabel({ clientId: "sol", name: "Pan", file: photo, from, madeWithAi: true }),
    ).toBe("Creada con IA")
    expect(importedLabel({ clientId: "sol", name: "Reel", file })).toBe("Importado")
  })
})
