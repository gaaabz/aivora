/**
 * How a repository-relative path is compared against a granted surface (§1.2, §3).
 *
 * Three callers need the same answer and must not answer it differently: the permission gate
 * decides whether a tool call touches a granted path, the team reader decides whether a worker's
 * `scope` entry stays inside the workspace root, and the delegation check decides whether a
 * requested path or a reported file is inside the worker's scope. This file is that one answer.
 *
 * Two rules are fixed here rather than at each caller:
 *  - an absolute path, a backslash-separated path, or a path that climbs above the root with `..`
 *    is outside every granted scope (§3: nothing above the granted roots), so it is refused rather
 *    than normalised into something inside,
 *  - a granted entry covers itself, the tree under it (a granted directory grants what is inside
 *    it and nothing above it), and its glob form. §1.2 rejects `**`, so `*` never crosses a `/`
 *    here and `**` is not special.
 */

/**
 * A repository-relative path in the form every grant is compared against, or `undefined` when no
 * grant could reach it: empty, absolute, backslash-separated, or climbing above the root.
 */
export function normalizePath(path: string): string | undefined {
  if (path.length === 0) return undefined
  if (path.startsWith("/") || path.includes("\\")) return undefined
  if (/^[A-Za-z]:/.test(path)) return undefined

  const segments: string[] = []
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue
    if (segment === "..") {
      if (segments.length === 0) return undefined
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return segments.length === 0 ? undefined : segments.join("/")
}

/** Whether one granted entry covers `path` (§1.2: a path, a tree, or a single-segment glob). */
export function entryGrants(entry: string, path: string): boolean {
  if (entry === path) return true
  if (path.startsWith(`${entry}/`)) return true
  if (!entry.includes("*") && !entry.includes("?")) return false

  let pattern = ""
  for (const character of entry) {
    if (character === "*") pattern += "[^/]*"
    else if (character === "?") pattern += "[^/]"
    else pattern += /[.*+?^${}()|[\]\\]/.test(character) ? `\\${character}` : character
  }
  return new RegExp(`^${pattern}$`).test(path)
}

/**
 * Whether a granted list covers `path`: every entry is compared, in declared order, and
 * `undefined` — no grants at all — covers nothing.
 */
export function grantsPath(grants: readonly string[] | undefined, path: string): boolean {
  if (grants === undefined) return false
  const normalized = normalizePath(path)
  if (normalized === undefined) return false
  return grants.some((grant) => {
    const entry = normalizePath(grant)
    return entry !== undefined && entryGrants(entry, normalized)
  })
}
