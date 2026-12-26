import type { BrowserControlState } from "./control"

export interface BrowserPanelState {
  readonly open: boolean
  readonly url: string
  readonly draft: string
  readonly reloads: number
  readonly message: string | null
  readonly blocked: readonly string[]
}

export const INITIAL_PANEL: BrowserPanelState = {
  open: false,
  url: "",
  draft: "",
  reloads: 0,
  message: null,
  blocked: [],
}

const SCHEME = /^https?:\/\//i

export function withScheme(input: string): string | null {
  const typed = input.trim()
  if (typed === "") return null
  return SCHEME.test(typed) ? typed : `https://${typed}`
}

export function submitted(state: BrowserPanelState): BrowserPanelState | null {
  const url = withScheme(state.draft)
  return url === null ? null : { ...state, url, draft: url, message: null, blocked: [] }
}

export function withBlocked(state: BrowserPanelState, origin: string): BrowserPanelState {
  return state.blocked.includes(origin) ? state : { ...state, blocked: [...state.blocked, origin] }
}

export function toggled(state: BrowserPanelState, control: BrowserControlState): BrowserPanelState {
  const merged = mergeControl(state, control)
  return { ...merged, open: control.open || control.message !== undefined }
}

export function toggledLocal(state: BrowserPanelState): BrowserPanelState {
  return { ...state, open: !state.open }
}

export function usedByAgent(state: BrowserPanelState, url: string | undefined): BrowserPanelState {
  const opened = { ...state, open: true, message: null, blocked: [] }
  return url === undefined ? opened : { ...opened, url, draft: url }
}

export function closedPanel(state: BrowserPanelState): BrowserPanelState {
  return { ...state, open: false }
}

export function reloaded(state: BrowserPanelState): BrowserPanelState {
  return { ...state, reloads: state.reloads + 1 }
}

export function mergeControl(
  state: BrowserPanelState,
  control: BrowserControlState,
): BrowserPanelState {
  return {
    ...state,
    open: control.open,
    url: control.url ?? state.url,
    draft: control.url ?? state.draft,
    message: control.message ?? null,
  }
}

export function navigated(
  state: BrowserPanelState,
  control: BrowserControlState,
): BrowserPanelState {
  return { ...mergeControl(state, control), open: control.open || state.open }
}
