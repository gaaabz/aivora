import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { join, relative } from "node:path"
import { pathToFileURL } from "node:url"
import { APP_NAME } from "../apps/desktop/src/installed-app.ts"
import { RELEASES_URL } from "../packages/contracts/src/app-update.ts"
import { LEGAL_FILES, OFFICIAL_SOURCE } from "./lib/release-source.mjs"

const ROOT = join(import.meta.dirname, "..")
const APP_BINARY = "Aivora.exe"
const MAC_APP = `${APP_NAME}.app`
const MAC_LICENSES = `${MAC_APP}/Contents/Resources/LICENSES.chromium.html`
const UPDATE_SOURCE = "resources/app-update.yml"
const MAC_UPDATE_SOURCE = `${MAC_APP}/Contents/Resources/app-update.yml`
const LEGAL_FOLDER = "licenses"
const MAC_LEGAL_FOLDER = `${MAC_APP}/Contents/Resources/licenses`
const TOOL_EMAILS = ["noreply@github.com", "t3code@users.noreply.github.com"]

const NAMES = [
  ["mapa de código", /\.map$/i],
  [
    "archivo de prueba",
    /(^|\/)(tests?|__tests__|__snapshots__|fixtures)\/|\.(test|spec)\.\w+$|(^|\/)vitest\./i,
  ],
  ["dependencia sin empaquetar", /(^|\/)node_modules\//],
  ["FFmpeg, FFprobe o GSAP", /(^|\/)(ffmpeg|ffprobe|gsap)[^/]*(\/|$)/i],
  ["documentación interna", /(^|\/)(AGENTS|CLAUDE|README|HARNESS-CONTRACT|DECISIONS)\.md$/i],
  ["archivo de claves o variables", /(^|\/)\.env|\.(pem|key|pfx|p12)$|(^|\/)(\.npmrc|id_\w+)$/i],
  [
    "datos locales",
    /(^|\/)(Local State|vault\.json|providers-secrets\.json|clients\.json|session-\w+\.json)$|\.(db|sqlite3?|log)$/i,
  ],
]

const CONTENTS = [
  ["mapa de código incrustado", /sourceMappingURL=data:application\/json/g],
  [
    "clave",
    /-----BEGIN [A-Z ]*PRIVATE KEY-----(\\n|\s)*[A-Za-z0-9+/=]{40}|\bsk-(ant-|proj-)?[A-Za-z0-9_-]{32,}|\bgh[pousr]_[A-Za-z0-9]{36}|\bgithub_pat_\w{40,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[\w-]{35}|\bxox[abprs]-[0-9A-Za-z-]{20,}/g,
  ],
  [
    "código de FFmpeg, FFprobe o GSAP",
    /the FFmpeg developers|@license Copyright 2008-\d{4}, GreenSock/g,
  ],
  [
    "ruta de un equipo",
    /\b[A-Za-z]:[\\/]+(Users[\\/]+(?!Public\b|Default\b)|a[\\/]+|projects[\\/]+)[\w.-]+[\\/]|(?<![\w.])\/(home\/(?!linuxbrew\/|user\/)|Users\/)[\w.-]+\//g,
  ],
]

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const asBytes = (text, encoding) => escaped(Buffer.from(text, encoding).toString("latin1"))

const officialAddress = new RegExp(`${escaped(RELEASES_URL)}(?![\\w.-])`, "g")
const sortedLines = (text) => text.trim().split("\n").sort().join("\n")

function matcher(terms) {
  const spelled = terms.flatMap((term) => [asBytes(term, "utf8"), asBytes(term, "utf16le")])
  return new RegExp(spelled.join("|"), "gi")
}

function* archived(archive) {
  const data = readFileSync(archive)
  const start = 8 + data.readUInt32LE(4)
  const header = JSON.parse(data.toString("utf8", 16, 16 + data.readUInt32LE(12)))
  const pending = Object.entries(header.files)
  for (const [name, entry] of pending) {
    if (entry.files !== undefined) {
      for (const [child, value] of Object.entries(entry.files)) {
        pending.push([`${name}/${child}`, value])
      }
    } else if (entry.offset !== undefined) {
      const from = start + Number(entry.offset)
      yield { name, data: data.subarray(from, from + entry.size) }
    }
  }
}

function* packaged(folder) {
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    const name = relative(folder, path).replaceAll("\\", "/")
    if (!name.endsWith(".asar")) yield { name, data: readFileSync(path) }
    else for (const file of archived(path)) yield { ...file, name: `${name}/${file.name}` }
  }
}

function electronName(name) {
  if (name === APP_BINARY) return "electron.exe"
  if (name === MAC_LICENSES) return "LICENSES.chromium.html"
  return name.startsWith(`${MAC_APP}/`) ? name.replaceAll(APP_NAME, "Electron") : name
}

export function inspectPackage(folder, { owner, machine, runtime }) {
  if (owner.length === 0) throw new Error("Falta el nombre del owner: la revisión no serviría.")
  const rules = [
    ...CONTENTS,
    ["nombre o correo del owner", matcher(owner)],
    [
      "ruta del equipo que lo generó",
      matcher(
        machine.flatMap((path) => [
          path.replaceAll("\\", "/"),
          path.replaceAll("\\", "\\\\"),
          path,
        ]),
      ),
    ],
  ]
  const mac = existsSync(join(folder, MAC_APP))
  const updateSource = mac ? MAC_UPDATE_SOURCE : UPDATE_SOURCE
  const source = join(folder, updateSource)
  const official =
    existsSync(source) && sortedLines(readFileSync(source, "utf8")) === sortedLines(OFFICIAL_SOURCE)
  const findings = official
    ? []
    : [{ name: updateSource, reason: "origen de las actualizaciones distinto del oficial" }]
  const legal = new Set()
  for (const file of LEGAL_FILES) {
    const name = `${mac ? MAC_LEGAL_FOLDER : LEGAL_FOLDER}/${file}`
    const path = join(folder, name)
    if (existsSync(path) && readFileSync(path).equals(readFileSync(join(ROOT, file)))) {
      legal.add(name)
    } else findings.push({ name, reason: "missing or different from the one in the repository" })
  }
  let files = 0
  for (const { name, data } of packaged(folder)) {
    files += 1
    if ((official && name === updateSource) || legal.has(name)) continue
    const electron = join(runtime, electronName(name))
    const original = existsSync(electron) ? readFileSync(electron) : undefined
    if (original?.equals(data)) continue
    for (const [reason, pattern] of NAMES) if (pattern.test(name)) findings.push({ name, reason })
    const text = data
      .toString("latin1")
      .replace(officialAddress, (address) => " ".repeat(address.length))
    for (const [reason, pattern] of rules) {
      for (const { 0: match, index } of text.matchAll(pattern)) {
        if (original?.toString("latin1", index, index + match.length) === match) continue
        findings.push({ name, reason, at: index })
      }
    }
  }
  return { files, findings }
}

export function ownerTerms(account, identities) {
  const people = identities
    .split("\n")
    .map((identity) => identity.split("\t"))
    .filter(([, email]) => !TOOL_EMAILS.includes(email?.toLowerCase()))
  return [...new Set([account, ...people.flat()])].filter(
    (term) => term.length > 3 && term.toLowerCase() !== APP_NAME.toLowerCase(),
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const folder = process.argv[2] ?? join(ROOT, "dist/installer/out/win-unpacked")
  const identities = execFileSync("git", ["log", "--format=%an%x09%ae%n%cn%x09%ce"], {
    cwd: ROOT,
    encoding: "utf8",
  })
  const { files, findings } = inspectPackage(folder, {
    owner: ownerTerms(process.env.GITHUB_REPOSITORY_OWNER ?? "", identities),
    machine: [ROOT, homedir()],
    runtime: join(ROOT, "node_modules/electron/dist"),
  })
  for (const { name, reason, at } of findings) {
    console.error(`${name}: ${reason}${at === undefined ? "" : ` (posición ${at})`}`)
  }
  if (files === 0) throw new Error(`No hay nada que revisar en ${folder}.`)
  console.log(`${files} archivos revisados, ${findings.length} problemas.`)
  if (findings.length > 0) process.exitCode = 1
}
