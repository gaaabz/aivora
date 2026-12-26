const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
}
const LAST_CODE_POINT = 0x10ffff

export interface Relation {
  readonly type: string
  readonly part: string
}

export interface WordContext {
  readonly headings: ReadonlyMap<string, number>
  readonly pictureLabel: (relationId: string) => string | undefined
}

export function plainXml(text: string): string {
  return text.replace(
    /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w{2,4}));/gi,
    (_whole, hex, decimal, name) => {
      if (name !== undefined) return NAMED[name] ?? ""
      const code = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16)
      return code > 0 && code <= LAST_CODE_POINT ? String.fromCodePoint(code) : ""
    },
  )
}

export function attribute(tag: string, name: string): string | undefined {
  const start = tag.indexOf(` ${name}=`)
  if (start === -1) return undefined
  const from = start + name.length + 3
  const end = tag.indexOf(tag.charAt(from - 1), from)
  return end === -1 ? undefined : plainXml(tag.slice(from, end))
}

export function readXml(
  xml: string,
  onTag: (name: string, tag: string) => void,
  onText: (text: string) => void = () => undefined,
): void {
  let at = 0
  while (at < xml.length) {
    const open = xml.indexOf("<", at)
    if (open === -1) return
    if (open > at) onText(xml.slice(at, open))
    const close = xml.indexOf(">", open)
    if (close === -1) return
    const tag = xml.slice(open + 1, close).replace(/\s/g, " ")
    onTag(tag.split(/[ /]/, tag.startsWith("/") ? 2 : 1).join("/"), tag)
    at = close + 1
  }
}

export function relationsOf(xml: string, part: string): ReadonlyMap<string, Relation> {
  const relations = new Map<string, Relation>()
  readXml(xml, (name, tag) => {
    const id = attribute(tag, "Id")
    const target = attribute(tag, "Target")
    if (name !== "Relationship" || id === undefined || target === undefined) return
    if (attribute(tag, "TargetMode") === "External") return
    const base = target.startsWith("/") ? [] : part.split("/").slice(0, -1)
    const path: string[] = []
    for (const step of [...base, ...target.split("/")]) {
      if (step === "..") path.pop()
      else if (step !== "" && step !== ".") path.push(step)
    }
    const type = attribute(tag, "Type")?.split("/").at(-1) ?? ""
    relations.set(id, { type, part: path.join("/") })
  })
  return relations
}

export function headingsOf(styles: string): ReadonlyMap<string, number> {
  const headings = new Map<string, number>()
  let style: string | undefined
  readXml(styles, (name, tag) => {
    if (name === "w:style") style = attribute(tag, "w:styleId")
    if (name !== "w:name" || style === undefined) return
    const found = attribute(tag, "w:val")?.toLowerCase()
    const level = found === "title" ? 1 : Number(/^heading ([1-6])$/.exec(found ?? "")?.[1])
    if (level > 0) headings.set(style, level)
  })
  return headings
}

export function wordText(xml: string, { headings, pictureLabel }: WordContext): string {
  const lines: string[] = []
  let line = ""
  let prefix = ""
  let reading = false
  let cells = 0
  let repeated = 0
  const flush = (): void => {
    const text = line.trim()
    if (text !== "") lines.push(prefix + text)
    line = ""
    prefix = ""
  }
  const picture = (id: string | undefined): void => {
    const label = id === undefined ? undefined : pictureLabel(id)
    if (label !== undefined) line += ` [${label}] `
  }
  readXml(
    xml,
    (name, tag) => {
      const closed = tag.endsWith("/")
      if (name === "mc:Fallback" && !closed) repeated += 1
      if (name === "/mc:Fallback") repeated -= 1
      if (repeated > 0) return
      switch (name) {
        case "w:t":
          reading = !closed
          break
        case "/w:t":
          reading = false
          break
        case "w:p":
        case "/w:p":
          if (cells === 0) flush()
          else line += " "
          break
        case "w:pStyle": {
          const level = headings.get(attribute(tag, "w:val") ?? "")
          if (level !== undefined && cells === 0) prefix = `${"#".repeat(level)} `
          break
        }
        case "w:numPr":
          if (cells === 0 && !closed) prefix ||= "- "
          break
        case "w:tab":
          if (attribute(tag, "w:pos") === undefined) line += "\t"
          break
        case "w:br":
        case "w:cr":
          line += cells === 0 ? "\n" : " "
          break
        case "w:tc":
          cells += 1
          break
        case "/w:tc":
          cells -= 1
          line += " | "
          break
        case "/w:tr":
          if (cells === 0) flush()
          break
        case "a:blip":
          picture(attribute(tag, "r:embed"))
          break
        case "v:imagedata":
          picture(attribute(tag, "r:id"))
          break
      }
    },
    (text) => {
      if (reading && repeated === 0) line += plainXml(text)
    },
  )
  flush()
  return lines.join("\n")
}
