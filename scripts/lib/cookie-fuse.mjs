import { realpathSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const electronBuilder = createRequire(import.meta.url).resolve("electron-builder")
const builder = createRequire(electronBuilder).resolve("app-builder-lib")
const { FuseV1Options, getCurrentFuseWire } = createRequire(builder)("@electron/fuses")
const ENABLED = "1".charCodeAt(0)

export async function requireCookieEncryption(executable) {
  const fuses = await getCurrentFuseWire(executable)
  if (fuses[FuseV1Options.EnableCookieEncryption] !== ENABLED) {
    throw new Error(`The cookie encryption fuse is off in ${executable}.`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const executable =
    process.argv[2] ?? join(import.meta.dirname, "../../dist/installer/out/win-unpacked/Aivora.exe")
  await requireCookieEncryption(executable)
  console.log("The cookie encryption fuse is on.")
}
