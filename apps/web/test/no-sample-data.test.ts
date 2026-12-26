import { readdir, readFile } from "node:fs/promises"
import { describe, expect, it } from "vitest"

const ROOT = new URL("../src/", import.meta.url)

describe("the app carries no sample data", () => {
  it("imports nothing from a fixture or from the tests", async () => {
    const files = (await readdir(ROOT, { recursive: true }))
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    expect(files.length).toBeGreaterThan(100)
    for (const file of files) {
      const source = await readFile(new URL(file, ROOT), "utf8")
      expect(source, file).not.toMatch(/from "[^"]*(fixture|\/test\/)[^"]*"/)
    }
  })
})
