import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

// @ts-expect-error
import { requireCookieEncryption } from "../../../scripts/lib/cookie-fuse.mjs"

const SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"
let folder = ""

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "aivora-fuse-"))
})

afterEach(() => {
  rmSync(folder, { recursive: true, force: true })
})

function executable(content: string): string {
  const path = join(folder, "Aivora.exe")
  writeFileSync(path, content, "latin1")
  return path
}

describe("the check of the cookie encryption fuse", () => {
  it("accepts an executable with the fuse on", async () => {
    const path = executable(`code${SENTINEL}\x01\x0811110001code`)
    await expect(requireCookieEncryption(path)).resolves.toBeUndefined()
  })

  it("refuses an executable with the fuse off, removed or without fuses", async () => {
    for (const wire of ["10110001", "1r110001"]) {
      const path = executable(`code${SENTINEL}\x01\x08${wire}code`)
      await expect(requireCookieEncryption(path)).rejects.toThrow("fuse is off")
    }
    await expect(requireCookieEncryption(executable("code"))).rejects.toThrow("sentinel")
  })
})
