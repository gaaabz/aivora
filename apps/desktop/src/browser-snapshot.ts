import type { BrowserSnapshotNode } from "@aivora/contracts"

const MAX_BYTES = 65_536
const MAX_NAME_LENGTH = 500
const REF_ROLES: ReadonlySet<string> = new Set([
  "button",
  "checkbox",
  "combobox",
  "gridcell",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
])
const FIELD_ROLES: ReadonlySet<string> = new Set(["combobox", "searchbox", "spinbutton", "textbox"])
const NAMED_ROLES: ReadonlySet<string> = new Set([
  "StaticText",
  "alert",
  "dialog",
  "heading",
  "image",
  "img",
  "status",
])
const STATES = ["checked", "disabled", "expanded", "pressed", "selected"]

interface AxValue {
  readonly value?: unknown
}

export interface AxNode {
  readonly nodeId: string
  readonly ignored?: boolean
  readonly role?: AxValue
  readonly name?: AxValue
  readonly properties?: readonly { readonly name: string; readonly value?: AxValue }[]
  readonly childIds?: readonly string[]
  readonly backendDOMNodeId?: number
}

export function axText(value: AxValue | undefined): string {
  return typeof value?.value === "string"
    ? value.value.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH)
    : ""
}

export function isTextField(role: string): boolean {
  return FIELD_ROLES.has(role)
}

function propertyOf(node: AxNode, name: string): unknown {
  return node.properties?.find((property) => property.name === name)?.value?.value
}

function isDialog(node: AxNode): boolean {
  const role = axText(node.role)
  return node.ignored !== true && (role === "dialog" || role === "alertdialog")
}

function describe(
  node: AxNode,
  recordedUrl: (url: string) => string,
): BrowserSnapshotNode | undefined {
  if (node.ignored === true) return undefined
  const role = axText(node.role)
  const name = axText(node.name)
  const actionable =
    node.backendDOMNodeId !== undefined &&
    (REF_ROLES.has(role) || (propertyOf(node, "focusable") === true && role !== "RootWebArea"))
  if (!actionable) return NAMED_ROLES.has(role) && name !== "" ? { role, name } : undefined
  const states = STATES.filter((state) =>
    [true, "true", "mixed"].includes(propertyOf(node, state) as string | boolean),
  )
  const url = propertyOf(node, "url")
  return {
    role,
    name,
    ref: node.backendDOMNodeId as number,
    ...(role === "link" && typeof url === "string" ? { url: recordedUrl(url) } : {}),
    ...(states.length === 0 ? {} : { states }),
  }
}

export function pageNodes(
  nodes: readonly AxNode[],
  recordedUrl: (url: string) => string,
): { readonly nodes: readonly BrowserSnapshotNode[]; readonly truncated: boolean } {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]))
  const seen = new Set<string>()
  const listed: BrowserSnapshotNode[] = []
  const dialogs = nodes.filter(isDialog).reverse()
  const pending = [...dialogs, ...nodes.slice(0, 1)].reverse()
  let bytes = 0
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (seen.has(node.nodeId)) continue
    seen.add(node.nodeId)
    const entry = describe(node, recordedUrl)
    if (entry !== undefined) {
      bytes += Buffer.byteLength(JSON.stringify(entry))
      if (bytes > MAX_BYTES) return { nodes: listed, truncated: true }
      listed.push(entry)
    }
    const spoken = entry?.ref !== undefined && (entry.name !== "" || isTextField(entry.role))
    for (const id of [...(node.childIds ?? [])].reverse()) {
      const child = byId.get(id)
      if (child === undefined) continue
      if (spoken && axText(child.role) === "StaticText") continue
      pending.push(child)
    }
  }
  return { nodes: listed, truncated: false }
}

export function withFieldValues(
  nodes: readonly BrowserSnapshotNode[],
  values: ReadonlyMap<number, string>,
): readonly BrowserSnapshotNode[] {
  return nodes.map((node) => {
    const value = node.ref === undefined ? undefined : values.get(node.ref)
    return value === undefined ? node : { ...node, value }
  })
}
