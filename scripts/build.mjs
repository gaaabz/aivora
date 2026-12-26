import { join } from "node:path"
import { build as viteBuild } from "vite"
import { buildRuntime, ROOT } from "./lib/stack.mjs"

/**
 * `pnpm build`: bundles the Electron runtime and builds the renderer.
 * The installer has its own build, `scripts/package.mjs`.
 */

const log = (line) => process.stdout.write(`${line}\n`)

await buildRuntime({ log })

await viteBuild({
  configFile: join(ROOT, "apps/web/vite.config.ts"),
  root: join(ROOT, "apps/web"),
  logLevel: "info",
})

log("aivora build: apps/desktop/dist + apps/web/dist")
