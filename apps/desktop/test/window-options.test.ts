import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8")
const styles = readFileSync(new URL("../../web/src/styles.css", import.meta.url), "utf8")

function capture(source: string, pattern: RegExp): string | undefined {
  return pattern.exec(source)?.[1]
}

describe("window options", () => {
  it("paints the window and the system buttons with the interface background", () => {
    const background = capture(styles, /--ink-950: (#\w+);/)
    expect(background).toBeDefined()
    expect(capture(main, /backgroundColor: "(#\w+)"/)).toBe(background)
    expect(capture(main, /titleBarOverlay: \{ color: "(#\w+)"/)).toBe(background)
  })

  it("keeps the system buttons above the one pixel border of the title bar", () => {
    const bar = Number(capture(styles, /--layout-titlebar: (\d+)px;/))
    expect(Number(capture(main, /titleBarOverlay: \{[^}]*height: (\d+)/))).toBe(bar - 1)
  })
})
