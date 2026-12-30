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
  "alertdialog",
  "dialog",
  "heading",
  "image",
  "img",
  "status",
])
const POPUP_ROLES: ReadonlySet<string> = new Set(["listbox", "menu"])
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

function blocks(dialog: AxNode): boolean {
  return propertyOf(dialog, "modal") === true || axText(dialog.role) === "alertdialog"
}

export function describe(
  node: AxNode,
  recordedUrl: (url: string) => string,
  refOf: (backendNodeId: number) => number = (id) => id,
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
    ref: refOf(node.backendDOMNodeId as number),
    ...(role === "link" && typeof url === "string" ? { url: recordedUrl(url) } : {}),
    ...(states.length === 0 ? {} : { states }),
  }
}

export function cutNodes(nodes: readonly BrowserSnapshotNode[]): {
  readonly nodes: readonly BrowserSnapshotNode[]
  readonly truncated: boolean
} {
  let bytes = 0
  const cut = nodes.findIndex((node) => {
    bytes += Buffer.byteLength(JSON.stringify(node))
    return bytes > MAX_BYTES
  })
  return cut === -1 ? { nodes, truncated: false } : { nodes: nodes.slice(0, cut), truncated: true }
}

export type FramePlace = Pick<BrowserSnapshotNode, "dialog" | "blocked">

export interface PageNodesOptions {
  readonly refOf?: (backendNodeId: number) => number
  readonly firstDialog?: number
  readonly within?: FramePlace
}

export interface PageNodes {
  readonly nodes: readonly BrowserSnapshotNode[]
  readonly truncated: boolean
  readonly dialogs: number
  readonly owners: ReadonlyMap<number, FramePlace>
}

function titleOf(dialog: AxNode, byId: ReadonlyMap<string, AxNode>): string {
  const name = axText(dialog.name)
  if (name !== "") return name
  let text = ""
  const pending = [dialog]
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    const said = node.ignored === true ? "" : axText(node.name)
    if (said !== "" && axText(node.role) === "heading") return said
    if (said !== "" && text === "" && axText(node.role) === "StaticText") text = said
    for (const id of [...(node.childIds ?? [])].reverse()) {
      const child = byId.get(id)
      if (child !== undefined) pending.push(child)
    }
  }
  return text
}

function inReadingOrder(
  nodes: readonly AxNode[],
  byId: ReadonlyMap<string, AxNode>,
): readonly AxNode[] {
  const ordered = new Set<AxNode>()
  const pending = nodes.slice(0, 1)
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (ordered.has(node)) continue
    ordered.add(node)
    for (const id of [...(node.childIds ?? [])].reverse()) {
      const child = byId.get(id)
      if (child !== undefined) pending.push(child)
    }
  }
  return [...ordered]
}

export function pageNodes(
  nodes: readonly AxNode[],
  recordedUrl: (url: string) => string,
  { refOf, firstDialog = 1, within = {} }: PageNodesOptions = {},
): PageNodes {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]))
  const seen = new Set<string>()
  const listed: BrowserSnapshotNode[] = []
  const owners = new Map<number, FramePlace>()
  const dialogs = inReadingOrder(nodes, byId).filter(isDialog).reverse()
  const indexes = new Map(dialogs.map(({ nodeId }, index) => [nodeId, firstDialog + index]))
  const top = dialogs.find(blocks)
  const topIndex = top === undefined ? undefined : indexes.get(top.nodeId)
  const pending = [...dialogs, ...nodes.slice(0, 1)]
    .reverse()
    .map((node) => ({ node, dialog: undefined as number | undefined, popup: false }))
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { node } = next
    if (seen.has(node.nodeId)) continue
    seen.add(node.nodeId)
    const own = indexes.get(node.nodeId)
    const dialog = own ?? next.dialog
    const popup = next.popup || POPUP_ROLES.has(axText(node.role))
    const behind = topIndex !== undefined && !popup && (dialog === undefined || dialog > topIndex)
    const shown = dialog ?? within.dialog
    const place: FramePlace = {
      ...(shown === undefined ? {} : { dialog: shown }),
      ...(behind || within.blocked === true ? { blocked: true } : {}),
    }
    if (node.backendDOMNodeId !== undefined) owners.set(node.backendDOMNodeId, place)
    const described = describe(node, recordedUrl, refOf)
    const entry =
      own === undefined
        ? described
        : {
            role: axText(node.role),
            name: titleOf(node, byId),
            ...(described?.ref === undefined ? {} : { ref: described.ref }),
            ...(blocks(node) ? { states: ["modal"] } : {}),
          }
    if (entry !== undefined) listed.push({ ...entry, ...place })
    const spoken = entry?.ref !== undefined && (entry.name !== "" || isTextField(entry.role))
    for (const id of [...(node.childIds ?? [])].reverse()) {
      const child = byId.get(id)
      if (child === undefined) continue
      if (spoken && own === undefined && axText(child.role) === "StaticText") continue
      pending.push({ node: child, dialog, popup })
    }
  }
  return { ...cutNodes(listed), dialogs: dialogs.length, owners }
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
