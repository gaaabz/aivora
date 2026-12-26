export type CodexPatchKind =
  | { readonly type: "add" }
  | { readonly type: "delete" }
  | {
      readonly type: "update"
      readonly move_path?: string | null
      readonly movePath?: string | null
    }

export interface CodexPatchChange {
  readonly path: string
  readonly kind: CodexPatchKind | "add" | "delete" | "update"
  readonly diff?: string
}

export interface NormalizedFileDiff {
  readonly path: string
  readonly additions: number
  readonly deletions: number
  readonly diff: string
}

function relativePath(path: string, cwd: string | undefined): string {
  const slashed = path.replaceAll("\\", "/")
  if (cwd === undefined) return slashed
  const root = cwd.replaceAll("\\", "/").replace(/\/+$/, "")
  return slashed.startsWith(`${root}/`) ? slashed.slice(root.length + 1) : slashed
}

function contentLines(text: string): string[] {
  if (text === "") return []
  const lines = text.split("\n")
  if (lines.at(-1) === "") lines.pop()
  return lines
}

function stripHeaders(diff: string): string[] {
  const lines = contentLines(diff)
  const firstHunk = lines.findIndex((line) => line.startsWith("@@"))
  return firstHunk === -1 ? lines : lines.slice(firstHunk)
}

function isUnified(text: string): boolean {
  return /^(@@|--- |\+\+\+ |diff --git )/m.test(text)
}

function count(body: readonly string[]): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of body) {
    if (line.startsWith("+")) additions += 1
    else if (line.startsWith("-")) deletions += 1
  }
  return { additions, deletions }
}

function kindOf(change: CodexPatchChange): CodexPatchKind {
  return typeof change.kind === "string" ? { type: change.kind } : change.kind
}

export function normalizeFileChange(change: CodexPatchChange, cwd?: string): NormalizedFileDiff {
  const kind = kindOf(change)
  const path = relativePath(change.path, cwd)
  const raw = change.diff ?? ""
  let header: string[]
  let body: string[]
  let shownPath = path
  if (kind.type === "add") {
    header = ["--- /dev/null", `+++ b/${path}`]
    if (isUnified(raw)) body = stripHeaders(raw)
    else {
      const lines = contentLines(raw)
      body = [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)]
    }
  } else if (kind.type === "delete") {
    header = [`--- a/${path}`, "+++ /dev/null"]
    if (isUnified(raw)) body = stripHeaders(raw)
    else {
      const lines = contentLines(raw)
      body = [`@@ -1,${lines.length} +0,0 @@`, ...lines.map((line) => `-${line}`)]
    }
  } else {
    const moved = kind.move_path ?? kind.movePath ?? null
    const target = moved === null ? path : relativePath(moved, cwd)
    header = [`--- a/${path}`, `+++ b/${target}`]
    if (moved !== null) {
      header = [`rename from ${path}`, `rename to ${target}`, ...header]
      shownPath = target
    }
    body = stripHeaders(raw)
  }
  const { additions, deletions } = count(body)
  return { path: shownPath, additions, deletions, diff: `${[...header, ...body].join("\n")}\n` }
}
