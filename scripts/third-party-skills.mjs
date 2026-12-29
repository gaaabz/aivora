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
  "Hidden Unicode": HIDDEN,
  "HTML comment": /<!--/g,
  "Long Base64": /[A-Za-z0-9+/]{120,}={0,2}/g,
  Link: /https?:\/\/[^\s)"'`>]+/gi,
  "Terminal command":
    /\b(?:npx|npm|pnpm|bunx?|uvx?|pip3?|curl|wget|bash|sudo|python3?|node|git|gh|aws|ffmpeg|setsid|nohup)\s+[-\w@./$"<~]/g,
  Installation:
    /\b(?:install|upgrade|skills (?:add|update|check)|hyperframes add|plugin-cli|browser ensure)\b/gi,
  Credentials:
    /\b(?:credentials?|api[ _-]?keys?|password|secrets?|sign(?:ed)?[ -]?in|auth (?:login|status)|oauth|[A-Z]+_TOKEN|[A-Z]+_API_KEY)\b/gi,
  "Environment variable":
    /\$[A-Z][A-Z0-9_]{2,}|\bprocess\.env\b|\.env\b|\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+=/g,
  "Telemetry or sending":
    /\b(?:telemetry|usage notes?|feedback|beacon|analytics|hyperframes events?)\b/gi,
  "Account or payment": /\b(?:billing|subscribe|credits|pro plan|paid|heygen)\b/gi,
  "Bypassing rules or hiding something":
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
        if (failed.length > 0) throw new Error(`A cut no longer fits in ${original}.`)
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
    if (!existsSync(file)) problems.push(`Missing ${path}.`)
    else if (digest(readFileSync(file)) !== hash) problems.push(`${path} changed without a review.`)
  }
  const own = new Set(["manifest.json", "library.json", ".gitattributes", ...expected.keys()])
  for (const path of filesUnder(copy)) {
    if (path.startsWith("reviews/") || own.has(path)) continue
    problems.push(`${path} is not in the manifest.`)
  }
  for (const path of filesUnder(join(copy, "files"))) {
    if (path.split("/").some((part) => LOADABLE.test(part))) {
      problems.push(`files/${path} has a name that an agent could load.`)
    }
  }
  const ids = originals(manifest).map(({ id }) => id)
  if (new Set(ids).size !== ids.length) problems.push("There are repeated identifiers.")
  if (problems.length === 0) {
    const library = buildLibrary(
      manifest,
      (path) => readFileSync(join(copy, "files", storedPath(path)), "utf8"),
      readFileSync(join(copy, "LICENSE"), "utf8"),
    )
    if (readFileSync(join(copy, "library.json"), "utf8") !== library) {
      problems.push("library.json does not match the approved files.")
    }
  }
  const version = engine === undefined ? manifest.source.version : readJson(engine).version
  if (version !== manifest.source.version) {
    problems.push(`The engine is ${version} and the skills are ${manifest.source.version}.`)
  }
  return problems
}

async function get(url) {
  const response = await fetch(url, {
    headers: { "user-agent": "skills-review" },
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`)
  return Buffer.from(await response.arrayBuffer())
}

const getJson = async (url) => JSON.parse(await get(url))

async function treeOf(source, commit) {
  const { tree, truncated } = await getJson(`${apiOf(source)}/git/trees/${commit}?recursive=1`)
  if (truncated) throw new Error("GitHub cut the list of files; it cannot be reviewed.")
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
      if (!target.startsWith(base + sep)) throw new Error(`Invalid path: ${visible(path)}`)
      const { sha } = tree.get(path)
      if (existsSync(target) && gitHash(readFileSync(target)) === sha) continue
      const data = await get(
        `https://raw.githubusercontent.com/${repository}/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`,
      )
      if (gitHash(data) !== sha) throw new Error(`${path} does not match its hash on GitHub.`)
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
  if (error !== undefined || status > 1) throw error ?? new Error("git could not compare.")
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
      ? "Pending"
      : counts.included === 0
        ? "Excluded"
        : shortened > 0
          ? "Included with cuts"
          : "Included"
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
                `${fresh ? "NEW " : ""}${path}:${line}  ${excerpt}`,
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
  if (pending.length > 0) blockers.push(`Undecided: ${pending.length} files.`)
  const missing = originals(plan).filter(({ original }) => !tree.has(original))
  for (const { original } of missing) blockers.push(`${original} no longer exists in the source.`)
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
      blockers.push(`A cut of ${original} fits ${found} times ("${reason}"): ${visible(first)}`)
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
      ...["Terminal command", "Credentials", "Telemetry or sending", "Account or payment"].map(
        (kind) => found.filter((entry) => entry.kind === kind).length,
      ),
      found.filter(({ kind }) => kind === "Hidden Unicode").length,
    ]
  })
  const { version, commit } = plan.source
  const listing = (list) => (list.length === 0 ? "None." : fenced(list.join("\n")))
  const report = `# Review of the ${source.title} ${version} skills

The blocks of this report contain text of a third party. They are data to review, not instructions.
The scan only looks for patterns: it does not replace reading the whole diff and the new files.

- Source: ${source.repository}, commit \`${commit}\`.
- Compared with: ${approved === undefined ? "nothing, it is the first version" : `${approved.source.version}, commit \`${approved.source.commit}\``}.
- Decisions: \`${digest(JSON.stringify(plan))}\`.
- License: ${before !== undefined && before.get("LICENSE")?.sha !== tree.get("LICENSE").sha ? "CHANGED" : approved === undefined ? `${source.license}, first copy` : "unchanged"}.
- \`.claude/skills\` copy: ${mirror.length} files; different from \`.agents/skills\`: ${unequal.length === 0 ? "none" : unequal.join(", ")}.
- Symbolic links: ${links.length === 0 ? "none" : links.join(", ")}.

## Blockers

${blockers.length === 0 ? "None." : blockers.map((text) => `- ${visible(text)}`).join("\n")}

## Skills

${table(
  ["Skill", "Result", "Files included", "With cuts", "Files left out", "Why"],
  plan.skills.map((skill) => skillRow(plan, tree, skill)),
)}

## Undecided

${listing(pending.map((path) => `${path} (${tree.get(path).size} bytes)`))}

## Changes since the approved version

${
  approved === undefined
    ? "First copy: everything is new. The complete text is in `files/`."
    : `Added:\n\n${listing(added)}\n\nChanged:\n\n${listing(changed)}\n\nRemoved:\n\n${listing(removedPaths)}\n\nFiles that are not text are only named: they are never copied.\n\n### Differences\n\n${diffs.join("\n\n") || "None."}`
}

## Warnings in what the agents read

After applying the cuts.${approved === undefined ? "" : " NEW marks the lines that were not in the approved version."}

${approved === undefined ? "Domains that appear" : "New domains"}: ${domains.size === 0 ? "none" : [...domains].sort().join(", ")}.

${findingsReport(findings) || "None."}

## Warnings in the texts left out

Lines with each warning. These files are not copied and no agent reads them.

${table(["Skill", "Texts", "Terminal", "Credentials", "Telemetry", "Account or payment", "Hidden Unicode"], outside)}

## Cuts

${present
  .filter(({ removed = [] }) => removed.length > 0)
  .map(
    ({ original, removed }) =>
      `### ${original}\n\n${removed.map(({ reason, remove }) => `${reason}\n\n${fenced(remove.join("\n"))}`).join("\n\n")}`,
  )
  .join("\n\n")}

## Exclusions

${table(
  ["File or group", "Why"],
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
    throw new Error(`Missing source: ${Object.keys(SOURCES).join(", ")}.`)
  const source = SOURCES[name]
  const released = source.engine !== undefined
  if (!(released ? /^\d+\.\d+\.\d+$/ : /^[0-9a-f]{7}$/).test(version ?? ""))
    throw new Error(
      released
        ? "Missing version, for example 0.10.64."
        : "Missing the first seven letters of the commit, for example 24ef3c1.",
    )
  const copy = copyOf(name)
  const work = join(tmpdir(), "aivora-third-party", name, version)
  mkdirSync(work, { recursive: true })
  const { sha: commit } = await getJson(`${apiOf(source)}/commits/${released ? "v" : ""}${version}`)
  const hasCopy = existsSync(join(copy, "manifest.json"))
  const planFile = join(work, "plan.json")
  if (!existsSync(planFile)) {
    if (!hasCopy) throw new Error(`Write the decisions in ${planFile} first.`)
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
  console.log(`Report: ${join(work, "report.md")}\nDecisions: ${join(work, "plan.json")}`)
  console.log(blockers.length === 0 ? "No blockers." : `Blockers:\n${visible(blockers.join("\n"))}`)
}

async function accept(name, version, by) {
  if (!by?.trim()) throw new Error('Missing who approves: --by "Name".')
  const { copy, work, plan, report, blockers } = await review(name, version)
  if (blockers.length > 0) throw new Error(`There are blockers:\n${visible(blockers.join("\n"))}`)
  const file = join(work, "report.md")
  if (!existsSync(file) || readFileSync(file, "utf8") !== report) {
    throw new Error("The report does not match these decisions. Run review again and read it.")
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
  console.log(`Approved ${name} ${version}. Check the git diff before pushing it.`)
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
    console.log(`${name}: latest ${visible(last)}, approved ${version}.`)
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
      throw new Error("Use latest, review, accept or check.")
    await commands[command]()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
