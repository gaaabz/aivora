import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Arch, Platform, build as pack } from "electron-builder"
import { build as viteBuild } from "vite"
import { APP_ID, APP_NAME } from "../apps/desktop/src/installed-app.ts"
import { licenseNotices } from "./lib/license-notices.mjs"
import { publishTarget } from "./lib/release-source.mjs"
import { buildRuntime, ROOT } from "./lib/stack.mjs"

const [VERSION = "0.0.0", TEST_FEED] = process.argv.slice(2)
const PUBLISH = publishTarget(TEST_FEED)
const WORK = TEST_FEED === undefined ? "dist/installer" : `dist/update-test/${VERSION}`
const APP = `${WORK}/app`
const LICENSES = `${WORK}/licenses`
const MAC = process.platform === "darwin"
const ICON = join(ROOT, "apps/web/src/assets/aivora-isotype.png")
const NOTICES = [{ from: LICENSES, to: "licenses" }]

rmSync(join(ROOT, WORK), { recursive: true, force: true })
mkdirSync(join(ROOT, LICENSES), { recursive: true })

const sources = await buildRuntime({ log: console.log, outdir: APP, sourcemap: false })
const collect = {
  name: "aivora:sources",
  generateBundle() {
    sources.push(...this.getModuleIds())
  },
}
await viteBuild({
  configFile: join(ROOT, "apps/web/vite.config.ts"),
  root: join(ROOT, "apps/web"),
  logLevel: "warn",
  build: { outDir: join(ROOT, APP, "web"), emptyOutDir: true, sourcemap: false },
  plugins: [collect],
  worker: { plugins: () => [collect] },
})

writeFileSync(join(ROOT, LICENSES, "THIRD-PARTY-NOTICES.md"), `${licenseNotices(sources)}\n`)
writeFileSync(
  join(ROOT, APP, "package.json"),
  JSON.stringify({
    name: "aivora",
    productName: APP_NAME,
    version: VERSION,
    description: APP_NAME,
    author: APP_NAME,
    main: "main.cjs",
  }),
)

await pack({
  projectDir: ROOT,
  targets: MAC
    ? Platform.MAC.createTarget("dmg", Arch[process.arch])
    : Platform.WINDOWS.createTarget("nsis", Arch.x64),
  publish: "never",
  config: {
    appId: APP_ID,
    productName: APP_NAME,
    directories: { app: APP, output: `${WORK}/out` },
    files: ["**/*", "!**/node_modules/**"],
    ...(MAC ? { extraResources: NOTICES } : { extraFiles: NOTICES }),
    electronLanguages: ["es", "es-419", "en-US"],
    npmRebuild: false,
    publish: PUBLISH,
    win: { icon: ICON },
    mac: {
      icon: ICON,
      category: "public.app-category.productivity",
      identity: "-",
      notarize: false,
      entitlements: join(ROOT, "scripts/mac-entitlements.plist"),
      extendInfo: {
        NSMicrophoneUsageDescription:
          "Aivora usa el micrófono solo mientras dictas un mensaje. El audio no sale de esta Mac.",
      },
    },
    dmg: { artifactName: `Aivora-${VERSION}-mac-${process.arch}.dmg` },
    nsis: {
      artifactName: `Aivora-Setup-${VERSION}-x64.exe`,
      oneClick: true,
      perMachine: false,
      deleteAppDataOnUninstall: false,
      packElevateHelper: false,
    },
  },
})
