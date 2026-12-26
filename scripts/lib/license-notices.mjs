import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT } from "./stack.mjs"

const PACKAGE_FOLDER = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//
const LICENSE_FILE = /^(licen[cs]e|notice|copying)/i
const read = (...path) => readFileSync(join(...path), "utf8")

function packageFolders(sources) {
  const styles = read(ROOT, "apps/web/src/styles.css")
  const folders = [...styles.matchAll(/@import "([^."][^"]*)"/g)].map(([, name]) =>
    join(ROOT, "apps/web/node_modules", name),
  )
  for (const source of sources) {
    const folder = PACKAGE_FOLDER.exec(source.replaceAll("\\", "/").replace("\0", ""))?.[1]
    if (folder !== undefined) folders.push(folder)
  }
  return folders
}

export function licenseNotices(sources) {
  const notices = new Map()
  for (const folder of packageFolders(sources)) {
    if (!existsSync(join(folder, "package.json"))) continue
    const { name, version, license } = JSON.parse(read(folder, "package.json"))
    if (name === undefined || notices.has(`${name} ${version}`)) continue
    const texts = readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
      .map((entry) => read(folder, entry.name).trim())
    notices.set(`${name} ${version}`, [`Licencia: ${license ?? "ver el texto"}`, ...texts])
  }
  notices.set("T3 Code", [read(ROOT, "LICENSE-t3code.md").split("\n---\n")[0].trim()])
  notices.set("HyperFrames skills", [read(ROOT, "LICENSE-hyperframes.md").trim()])
  for (const library of readdirSync(join(ROOT, "third_party"))) {
    notices.set(library, [read(ROOT, "third_party", library, "LICENSE").trim()])
  }
  return [...notices]
    .sort(([one], [other]) => one.localeCompare(other, "en"))
    .map(([title, texts]) => [`## ${title}`, ...texts].join("\n\n"))
    .join("\n\n")
}
