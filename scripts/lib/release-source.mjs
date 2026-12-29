import { RELEASES_URL } from "../../packages/contracts/src/app-update.ts"

const [owner, repo] = new URL(RELEASES_URL).pathname.split("/").slice(1)

export const LEGAL_FILES = ["LICENSE", "NOTICE"]

export const OFFICIAL_SOURCE = `owner: ${owner}
repo: ${repo}
provider: github
updaterCacheDirName: aivora-updater
`

export function publishTarget(testFeed) {
  if (testFeed === undefined) return { provider: "github", owner, repo }
  if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(testFeed)) {
    throw new Error("La dirección de prueba solo puede ser http://127.0.0.1:<puerto>/.")
  }
  return { provider: "generic", url: testFeed }
}
