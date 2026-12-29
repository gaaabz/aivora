export interface SearchFields {
  readonly name: string
  readonly description?: string
}

const BOUNDARY = /[\s/_.:-]/

export function normalizeSearchText(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim()
}

function scoreText(value: string, query: string, base: number): number | undefined {
  if (value === query) return base
  const first = value.indexOf(query)
  if (first < 0) return undefined
  if (first === 0) return base + 2
  for (let at = first; at >= 0; at = value.indexOf(query, at + 1)) {
    if (BOUNDARY.test(value[at - 1] ?? "")) return base + 4
  }
  return base + 6
}

function isSubsequence(value: string, query: string): boolean {
  let at = 0
  for (const character of value) if (character === query[at]) at += 1
  return at === query.length
}

function scoreOf({ name, description = "" }: SearchFields, query: string): number | undefined {
  const value = normalizeSearchText(name)
  return (
    scoreText(value, query, 0) ??
    scoreText(normalizeSearchText(description), query, 20) ??
    (isSubsequence(value, query) ? 100 : undefined)
  )
}

export function rankMatches<T>(
  items: readonly T[],
  search: string,
  fieldsOf: (item: T) => SearchFields,
): readonly T[] {
  const query = normalizeSearchText(search)
  if (query === "") return items
  return items
    .flatMap((item) => {
      const score = scoreOf(fieldsOf(item), query)
      return score === undefined ? [] : [{ item, score }]
    })
    .sort((a, b) => a.score - b.score)
    .map(({ item }) => item)
}
