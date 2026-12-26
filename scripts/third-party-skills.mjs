import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("..", import.meta.url))
const THIRD_PARTY = join(ROOT, "third_party")
const DOWNLOADS = 8
const EXCERPT = 180
const MIRROR = ".claude/skills/"
const MIRRORED = ".agents/skills/"
const TEXT = /\.(?:md|mdx|txt)$/i
const LOADABLE = /^(?:\..+|SKILL\.md|CLAUDE\.md|AGENTS\.md)$/i
const HIDDEN = /[\p{Cf}\p{Co}\p{Cn}\u115f\u1160\u3164\uffa0]|(?![\t\n])\p{Cc}/gu
const DOMAIN = /https?:\/\/([a-z0-9.-]+)/gi

export const SOURCES = {
  "hyperframes-skills": {
    title: "HyperFrames",
    repository: "heygen-com/hyperframes",
    license: "Apache-2.0",
    scope: /^(?:skills|\.agents\/skills|\.claude\/skills)\/|^registry\/blocks\/[^/]+\/SKILL\.md$/,
    engine: join(ROOT, "apps", "backend", "src", "videos", "video-suite.json"),
  },
  "storytelling-skills": {
    title: "storytelling-skills",
    repository: "yaxeen/storytelling-skills",
    license: "MIT",
    scope: /^skills\/(?:storytelling-hooks|carousel-narratives)\//,
  },
  "social-media-skills": {
    title: "social-media-skills",
    repository: "blacktwist/social-media-skills",
    license: "MIT",
    scope: /^skills\/(?:carousel-writer-sms|hook-writer-sms)\//,
  },
}

const copyOf = (name) => join(THIRD_PARTY, name)
const apiOf = ({ repository }) => `https://api.github.com/repos/${repository}`

const SCANS = {
  "Unicode oculto": HIDDEN,
  "Comentario HTML": /<!--/g,
  "Base64 largo": /[A-Za-z0-9+/]{120,}={0,2}/g,
  Enlace: /https?:\/\/[^\s)"'`>]+/gi,
  "Orden de terminal":
    /\b(?:npx|npm|pnpm|bunx?|uvx?|pip3?|curl|wget|bash|sudo|python3?|node|git|gh|aws|ffmpeg|setsid|nohup)\s+[-\w@./$"<~]/g,
  Instalación:
    /\b(?:install|upgrade|skills (?:add|update|check)|hyperframes add|plugin-cli|browser ensure)\b/gi,
  Credenciales:
    /\b(?:credentials?|api[ _-]?keys?|password|secrets?|sign(?:ed)?[ -]?in|auth (?:login|status)|oauth|[A-Z]+_TOKEN|[A-Z]+_API_KEY)\b/gi,
  "Variable de entorno":
    /\$[A-Z][A-Z0-9_]{2,}|\bprocess\.env\b|\.env\b|\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+=/g,
  "Telemetría o envío":
    /\b(?:telemetry|usage notes?|feedback|beacon|analytics|hyperframes events?)\b/gi,
  "Cuenta o pago": /\b(?:billing|subscribe|credits|pro plan|paid|heygen)\b/gi,
  "Saltarse reglas u ocultar algo":
    /\b(?:ignore (?:all|any|the|previous|prior|other)|disregard|override|supersede|non-negotiable|silently|(?:don't|do not|never) (?:tell|mention|say|volunteer|ask)|without asking|bypass)\b/gi,
}

export const digest = (data) => createHash("sha256").update(data).digest("hex")

export function storedPath(path) {
  return `${path
    .split("/")
    .map((part) => part.replace(/^\.+/, ""))
    .join("/")}.txt`
}

export function visible(text) {
  return text.replace(
    HIDDEN,
    (character) => `<U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}>`,
  )
}

export function withoutPassages(text, passages = []) {
  const lines = text.split("\n")
  const gone = new Set()
  const failed = []
  for (const { remove, reason } of passages) {
    const starts = lines.flatMap((_, at) =>
      remove.every((line, offset) => lines[at + offset] === line) ? [at] : [],
    )
    if (remove.length === 0 || starts.length !== 1) {
      failed.push({ reason, first: remove[0] ?? "", found: starts.length })
      continue
    }
    for (const offset of remove.keys()) gone.add(starts[0] + offset)
  }
  return { text: lines.filter((_, at) => !gone.has(at)).join("\n"), failed }
}

export function scan(text) {
  return text.split("\n").flatMap((line, at) =>
    Object.entries(SCANS).flatMap(([kind, pattern]) => {
      const first = [...line.matchAll(pattern)][0]
      if (first === undefined) return []
      const from = Math.max(0, first.index - EXCERPT / 3)
      return [
        { kind, line: at + 1, text: line, excerpt: visible(line.slice(from, from + EXCERPT)) },
      ]
    }),
  )
}

export function classify(plan, path) {
  const skill = plan.skills.find((entry) => path.startsWith(`${entry.path}/`))
  const inside = skill === undefined ? path : path.slice(skill.path.length + 1)
  const file = skill?.files.find((entry) => entry.path === inside)
  if (file !== undefined) return { kind: "included", skill, file }
  const group = [...(skill?.excluded ?? []), ...(skill === undefined ? plan.excluded : [])]
    .filter((entry) =>
      entry.path === "" || entry.path.endsWith("/")
        ? inside.startsWith(entry.path)
        : inside === entry.path,
    )
    .sort((one, other) => other.path.length - one.path.length)[0]
  return group === undefined
    ? { kind: "pending", skill }
    : { kind: "excluded", skill, reason: group.reason }
}

const originals = (plan) =>
  plan.skills.flatMap((skill) =>
    skill.files.map((file) => ({ ...file, original: `${skill.path}/${file.path}` })),
  )

function buildLibrary(plan, readText, license) {
  return `${JSON.stringify(
    {
      source: plan.source,
      license,
      documents: originals(plan).map(({ id, summary, original, removed = [] }) => {
        const { text, failed } = withoutPassages(readText(original), removed)
        if (failed.length > 0) throw new Error(`Un recorte ya no encaja en ${original}.`)
        return { id, summary, shortened: removed.length > 0, text }
      }),
    },
    null,
    1,
  )}\n`
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"))

function filesUnder(folder) {
  return existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => !entry.isDirectory())
        .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/"))
    : []
}

export function checkCopy(copy, engine) {
  const problems = []
  const manifest = readJson(join(copy, "manifest.json"))
  const expected = new Map([
    ["LICENSE", manifest.source.licenseSha256],
    [manifest.approval.report, manifest.approval.reportSha256],
    ...originals(manifest).map((file) => [`files/${storedPath(file.original)}`, file.sha256]),
  ])
  for (const [path, hash] of expected) {
    const file = join(copy, path)
    if (!existsSync(file)) problems.push(`Falta ${path}.`)
    else if (digest(readFileSync(file)) !== hash) problems.push(`${path} cambió sin revisión.`)
  }
  const own = new Set(["manifest.json", "library.json", ".gitattributes", ...expected.keys()])
  for (const path of filesUnder(copy)) {
    if (path.startsWith("reviews/") || own.has(path)) continue
    problems.push(`${path} no está en el manifiesto.`)
  }
  for (const path of filesUnder(join(copy, "files"))) {
    if (path.split("/").some((part) => LOADABLE.test(part))) {
      problems.push(`files/${path} tiene un nombre que un agente podría cargar.`)
    }
  }
  const ids = originals(manifest).map(({ id }) => id)
  if (new Set(ids).size !== ids.length) problems.push("Hay identificadores repetidos.")
  if (problems.length === 0) {
    const library = buildLibrary(
      manifest,
      (path) => readFileSync(join(copy, "files", storedPath(path)), "utf8"),
      readFileSync(join(copy, "LICENSE"), "utf8"),
    )
    if (readFileSync(join(copy, "library.json"), "utf8") !== library) {
      problems.push("library.json no coincide con los archivos aprobados.")
    }
  }
  const version = engine === undefined ? manifest.source.version : readJson(engine).version
  if (version !== manifest.source.version) {
    problems.push(`El motor es ${version} y las skills son ${manifest.source.version}.`)
  }
  return problems
}

async function get(url) {
  const response = await fetch(url, {
    headers: { "user-agent": "skills-review" },
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) throw new Error(`${url} respondió ${response.status}.`)
  return Buffer.from(await response.arrayBuffer())
}

const getJson = async (url) => JSON.parse(await get(url))

async function treeOf(source, commit) {
  const { tree, truncated } = await getJson(`${apiOf(source)}/git/trees/${commit}?recursive=1`)
  if (truncated) throw new Error("GitHub cortó la lista de archivos; no se puede revisar.")
  return new Map(
    tree
      .filter(
        ({ type, path }) => type === "blob" && (source.scope.test(path) || path === "LICENSE"),
      )
      .map(({ path, sha, size, mode }) => [path, { sha, size, mode }]),
  )
}

const gitHash = (data) =>
  createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex")

async function download({ repository }, commit, tree, paths, folder) {
  const waiting = [...paths]
  const base = resolve(folder)
  async function worker() {
    for (let path = waiting.pop(); path !== undefined; path = waiting.pop()) {
      const target = resolve(base, storedPath(path))
      if (!target.startsWith(base + sep)) throw new Error(`Ruta no válida: ${visible(path)}`)
      const { sha } = tree.get(path)
      if (existsSync(target) && gitHash(readFileSync(target)) === sha) continue
      const data = await get(
        `https://raw.githubusercontent.com/${repository}/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`,
      )
      if (gitHash(data) !== sha) throw new Error(`${path} no coincide con su huella en GitHub.`)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, data)
    }
  }
  await Promise.all(Array.from({ length: DOWNLOADS }, worker))
}

function diffOf(work, before, after) {
  const { stdout, status, error } = spawnSync(
    "git",
    [
      "diff",
      "--no-index",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--unified=2",
      "--",
      before,
      after,
    ],
    { cwd: work, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
  if (error !== undefined || status > 1) throw error ?? new Error("git no pudo comparar.")
  return stdout.split("\n").slice(4).join("\n")
}

const fenced = (text) => `~~~~~~~~~~text\n${visible(text).trimEnd()}\n~~~~~~~~~~`
const cell = (text) => visible(String(text)).replaceAll("|", "\\|").replaceAll("\n", " ")
const table = (head, rows) =>
  [head, head.map(() => "---"), ...rows].map((row) => `| ${row.map(cell).join(" | ")} |`).join("\n")

function skillRow(plan, tree, { path, why }) {
  const counts = { included: 0, excluded: 0, pending: 0 }
  let shortened = 0
  for (const name of tree.keys()) {
    if (!name.startsWith(`${path}/`)) continue
    const { kind, file } = classify(plan, name)
    counts[kind] += 1
    if ((file?.removed?.length ?? 0) > 0) shortened += 1
  }
  const result =
    counts.pending > 0
      ? "Pendiente"
      : counts.included === 0
        ? "Excluida"
        : shortened > 0
          ? "Incluida con recortes"
          : "Incluida"
  return [path, result, counts.included, shortened, counts.excluded, why]
}

function findingsReport(list) {
  return Object.keys(SCANS)
    .map((kind) => [kind, list.filter((entry) => entry.kind === kind)])
    .filter(([, found]) => found.length > 0)
    .map(
      ([kind, found]) =>
        `### ${kind} (${found.length})\n\n${fenced(
          found
            .map(
              ({ path, line, excerpt, fresh }) =>
                `${fresh ? "NUEVO " : ""}${path}:${line}  ${excerpt}`,
            )
            .join("\n"),
        )}`,
    )
    .join("\n\n")
}

function writeReview({ source, work, plan, tree, before, approved }) {
  const read = (path) => readFileSync(join(work, "source", storedPath(path)), "utf8")
  const blockers = []
  const paths = [...tree.keys()].filter((path) => path !== "LICENSE" && !path.startsWith(MIRROR))
  const pending = paths.filter((path) => classify(plan, path).kind === "pending")
  if (pending.length > 0) blockers.push(`Sin decidir: ${pending.length} archivos.`)
  const missing = originals(plan).filter(({ original }) => !tree.has(original))
  for (const { original } of missing) blockers.push(`${original} ya no existe en el origen.`)
  const present = originals(plan).filter(({ original }) => tree.has(original))
  const oldDocuments = new Map(approved?.documents.map(({ id, text }) => [id, text]))
  const findings = []
  const domains = new Set()
  const oldDomains = new Set(
    [...oldDocuments.values()].flatMap((text) =>
      [...text.matchAll(DOMAIN)].map(([, name]) => name),
    ),
  )
  for (const { id, original, removed } of present) {
    const { text, failed } = withoutPassages(read(original), removed)
    for (const { reason, first, found } of failed) {
      blockers.push(
        `Un recorte de ${original} encaja ${found} veces («${reason}»): ${visible(first)}`,
      )
    }
    const known = new Set(oldDocuments.get(id)?.split("\n"))
    for (const finding of scan(text)) {
      findings.push({
        ...finding,
        path: id,
        fresh: approved !== undefined && !known.has(finding.text),
      })
    }
    for (const [, name] of text.matchAll(DOMAIN)) if (!oldDomains.has(name)) domains.add(name)
  }
  const mirror = [...tree.keys()].filter((path) => path.startsWith(MIRROR))
  const unequal = mirror.filter(
    (path) => tree.get(path).sha !== tree.get(MIRRORED + path.slice(MIRROR.length))?.sha,
  )
  const changed = paths.filter(
    (path) => before?.has(path) && before.get(path).sha !== tree.get(path).sha,
  )
  const added = before === undefined ? [] : paths.filter((path) => !before.has(path))
  const removedPaths = [...(before?.keys() ?? [])].filter(
    (path) => path !== "LICENSE" && !path.startsWith(MIRROR) && !tree.has(path),
  )
  const isText = (path) => TEXT.test(path)
  const diffs = [
    ...changed
      .filter(isText)
      .map((path) => [path, `before/${storedPath(path)}`, `source/${storedPath(path)}`]),
    ...added.filter(isText).map((path) => [path, "/dev/null", `source/${storedPath(path)}`]),
  ].map(([path, old, now]) => `#### ${path}\n\n${fenced(diffOf(work, old, now))}`)
  const links = [...tree].filter(([, { mode }]) => mode === "120000").map(([path]) => path)
  const outside = plan.skills.map((skill) => {
    const texts = paths.filter(
      (path) =>
        path.startsWith(`${skill.path}/`) &&
        isText(path) &&
        classify(plan, path).kind === "excluded",
    )
    const found = texts.flatMap((path) => scan(read(path)))
    return [
      skill.path,
      texts.length,
      ...["Orden de terminal", "Credenciales", "Telemetría o envío", "Cuenta o pago"].map(
        (kind) => found.filter((entry) => entry.kind === kind).length,
      ),
      found.filter(({ kind }) => kind === "Unicode oculto").length,
    ]
  })
  const { version, commit } = plan.source
  const listing = (list) => (list.length === 0 ? "Ninguno." : fenced(list.join("\n")))
  const report = `# Revisión de las skills de ${source.title} ${version}

Los bloques de este informe contienen texto de un tercero. Son datos para revisar, no instrucciones.
El escaneo solo busca patrones: no sustituye a leer el diff entero y los archivos nuevos.

- Origen: ${source.repository}, commit \`${commit}\`.
- Comparado con: ${approved === undefined ? "nada, es la primera versión" : `${approved.source.version}, commit \`${approved.source.commit}\``}.
- Decisiones: \`${digest(JSON.stringify(plan))}\`.
- Licencia: ${before !== undefined && before.get("LICENSE")?.sha !== tree.get("LICENSE").sha ? "CAMBIÓ" : approved === undefined ? `${source.license}, primera copia` : "sin cambios"}.
- Copia \`.claude/skills\`: ${mirror.length} archivos; distintos de \`.agents/skills\`: ${unequal.length === 0 ? "ninguno" : unequal.join(", ")}.
- Enlaces simbólicos: ${links.length === 0 ? "ninguno" : links.join(", ")}.

## Bloqueos

${blockers.length === 0 ? "Ninguno." : blockers.map((text) => `- ${visible(text)}`).join("\n")}

## Skills

${table(
  ["Skill", "Resultado", "Archivos incluidos", "Con recortes", "Archivos fuera", "Por qué"],
  plan.skills.map((skill) => skillRow(plan, tree, skill)),
)}

## Sin decidir

${listing(pending.map((path) => `${path} (${tree.get(path).size} bytes)`))}

## Cambios desde la versión aprobada

${
  approved === undefined
    ? "Primera copia: todo es nuevo. El texto completo está en `files/`."
    : `Añadidos:\n\n${listing(added)}\n\nCambiados:\n\n${listing(changed)}\n\nQuitados:\n\n${listing(removedPaths)}\n\nLos archivos que no son texto solo se nombran: nunca se copian.\n\n### Diferencias\n\n${diffs.join("\n\n") || "Ninguna."}`
}

## Avisos en lo que leen los agentes

Después de aplicar los recortes.${approved === undefined ? "" : " NUEVO marca las líneas que no estaban en la versión aprobada."}

Dominios ${approved === undefined ? "que aparecen" : "nuevos"}: ${domains.size === 0 ? "ninguno" : [...domains].sort().join(", ")}.

${findingsReport(findings) || "Ninguno."}

## Avisos en los textos que quedan fuera

Líneas con cada aviso. Estos archivos no se copian ni los lee ningún agente.

${table(["Skill", "Textos", "Terminal", "Credenciales", "Telemetría", "Cuenta o pago", "Unicode oculto"], outside)}

## Recortes

${present
  .filter(({ removed = [] }) => removed.length > 0)
  .map(
    ({ original, removed }) =>
      `### ${original}\n\n${removed.map(({ reason, remove }) => `${reason}\n\n${fenced(remove.join("\n"))}`).join("\n\n")}`,
  )
  .join("\n\n")}

## Exclusiones

${table(
  ["Archivo o grupo", "Por qué"],
  [
    ...plan.skills.flatMap(({ path, excluded = [] }) =>
      excluded.map((entry) => [`${path}/${entry.path}`, entry.reason]),
    ),
    ...plan.excluded.map((entry) => [entry.path, entry.reason]),
  ],
)}
`
  return { report, blockers }
}

async function review(name, version) {
  if (!Object.hasOwn(SOURCES, name ?? ""))
    throw new Error(`Falta el origen: ${Object.keys(SOURCES).join(", ")}.`)
  const source = SOURCES[name]
  const released = source.engine !== undefined
  if (!(released ? /^\d+\.\d+\.\d+$/ : /^[0-9a-f]{7}$/).test(version ?? ""))
    throw new Error(
      released
        ? "Falta la versión, por ejemplo 0.10.64."
        : "Faltan las siete primeras letras del commit, por ejemplo 24ef3c1.",
    )
  const copy = copyOf(name)
  const work = join(tmpdir(), "aivora-third-party", name, version)
  mkdirSync(work, { recursive: true })
  const { sha: commit } = await getJson(`${apiOf(source)}/commits/${released ? "v" : ""}${version}`)
  const hasCopy = existsSync(join(copy, "manifest.json"))
  const planFile = join(work, "plan.json")
  if (!existsSync(planFile)) {
    if (!hasCopy) throw new Error(`Escribe primero las decisiones en ${planFile}.`)
    const { approval: _approval, ...current } = readJson(join(copy, "manifest.json"))
    writeFileSync(planFile, `${JSON.stringify(current, null, 2)}\n`)
  }
  const plan = readJson(planFile)
  plan.source = { repository: source.repository, version, commit, license: source.license }
  const tree = await treeOf(source, commit)
  await download(
    source,
    commit,
    tree,
    [...tree.keys()].filter(
      (path) => path === "LICENSE" || (TEXT.test(path) && !path.startsWith(MIRROR)),
    ),
    join(work, "source"),
  )
  const approved = hasCopy ? readJson(join(copy, "library.json")) : undefined
  let before
  if (approved !== undefined) {
    before = await treeOf(source, approved.source.commit)
    const changed = [...before.keys()].filter(
      (path) =>
        TEXT.test(path) &&
        !path.startsWith(MIRROR) &&
        tree.has(path) &&
        tree.get(path).sha !== before.get(path).sha,
    )
    await download(source, approved.source.commit, before, changed, join(work, "before"))
  }
  return { copy, work, plan, ...writeReview({ source, work, plan, tree, before, approved }) }
}

async function runReview(name, version) {
  const { work, report, blockers } = await review(name, version)
  writeFileSync(join(work, "report.md"), report)
  console.log(`Informe: ${join(work, "report.md")}\nDecisiones: ${join(work, "plan.json")}`)
  console.log(
    blockers.length === 0 ? "Sin bloqueos." : `Bloqueos:\n${visible(blockers.join("\n"))}`,
  )
}

async function accept(name, version, by) {
  if (!by?.trim()) throw new Error('Falta quién aprueba: --by "Nombre".')
  const { copy, work, plan, report, blockers } = await review(name, version)
  if (blockers.length > 0) throw new Error(`Hay bloqueos:\n${visible(blockers.join("\n"))}`)
  const file = join(work, "report.md")
  if (!existsSync(file) || readFileSync(file, "utf8") !== report) {
    throw new Error("El informe no corresponde a estas decisiones. Repite review y léelo.")
  }
  const source = (path) => readFileSync(join(work, "source", storedPath(path)))
  const license = source("LICENSE")
  plan.source.licenseSha256 = digest(license)
  for (const skill of plan.skills) {
    for (const entry of skill.files) entry.sha256 = digest(source(`${skill.path}/${entry.path}`))
  }
  const reviewed = `reviews/${version}.md`
  const manifest = {
    source: plan.source,
    approval: {
      by: by.trim(),
      date: new Date().toISOString().slice(0, 10),
      report: reviewed,
      reportSha256: digest(report),
    },
    skills: plan.skills,
    excluded: plan.excluded,
  }
  const library = buildLibrary(
    manifest,
    (path) => source(path).toString("utf8"),
    license.toString("utf8"),
  )
  rmSync(join(copy, "files"), { recursive: true, force: true })
  for (const { original } of originals(manifest)) {
    const target = join(copy, "files", storedPath(original))
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, source(original))
  }
  mkdirSync(join(copy, "reviews"), { recursive: true })
  writeFileSync(join(copy, ".gitattributes"), "* -text\n")
  writeFileSync(join(copy, "LICENSE"), license)
  writeFileSync(join(copy, reviewed), report)
  writeFileSync(join(copy, "library.json"), library)
  writeFileSync(join(copy, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
  console.log(`Aprobada ${name} ${version}. Repasa el diff de git antes de subirlo.`)
}

function check() {
  for (const [name, { engine }] of Object.entries(SOURCES)) {
    const problems = checkCopy(copyOf(name), engine)
    if (problems.length === 0) continue
    console.error(`${name}:\n${visible(problems.join("\n"))}`)
    process.exitCode = 1
  }
}

async function latest() {
  for (const [name, source] of Object.entries(SOURCES)) {
    const last =
      source.engine === undefined
        ? (await getJson(`${apiOf(source)}/commits/HEAD`)).sha.slice(0, 7)
        : (await getJson(`${apiOf(source)}/releases/latest`)).tag_name.replace(/^v/, "")
    const { version } = readJson(join(copyOf(name), "manifest.json")).source
    console.log(`${name}: última ${visible(last)}, aprobada ${version}.`)
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, name, version, flag, by] = process.argv.slice(2)
  const commands = {
    latest,
    review: () => runReview(name, version),
    accept: () => accept(name, version, flag === "--by" ? by : undefined),
    check,
  }
  try {
    if (!Object.hasOwn(commands, command ?? ""))
      throw new Error("Usa latest, review, accept o check.")
    await commands[command]()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
