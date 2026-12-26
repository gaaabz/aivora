import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { build } from "esbuild"
import { afterEach, describe, expect, it } from "vitest"
import { BACKEND_BUNDLE_OPTIONS, ROOT } from "../lib/stack.mjs"

const require = createRequire(import.meta.url)
let directory

afterEach(() => {
  if (directory !== undefined) rmSync(directory, { recursive: true, force: true })
  directory = undefined
})

describe("the backend bundle", () => {
  it("loads the Claude SDK with the options the app is bundled with", async () => {
    directory = realpathSync(mkdtempSync(join(tmpdir(), "aivora-backend-bundle-")))
    const outfile = join(directory, "sdk.cjs")
    await build({
      ...BACKEND_BUNDLE_OPTIONS,
      stdin: {
        contents:
          'export { query } from "@anthropic-ai/claude-agent-sdk"\nexport const url = import.meta.url',
        resolveDir: join(ROOT, "apps/backend"),
      },
      outfile,
    })

    const bundled = require(outfile)

    expect(bundled.url).toBe(pathToFileURL(outfile).href)
    expect(bundled.query).toBeTypeOf("function")
  })
})
