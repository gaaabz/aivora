export const LOTE_EMPTY_TEXT =
  "Las publicaciones que prepare el agente en este chat aparecerán aquí para revisarlas y programarlas."

export interface LoteState {
  readonly open: boolean
  readonly selectedId: string | null
}

export const LOTE_CLOSED: LoteState = { open: false, selectedId: null }

export function openLote(state: LoteState, id?: string): LoteState {
  return { open: true, selectedId: id ?? state.selectedId }
}

export function closeLote(state: LoteState): LoteState {
  return state.open ? { ...state, open: false } : state
}

export function toggleLote(state: LoteState): LoteState {
  return state.open ? closeLote(state) : openLote(state)
}

export function selectLote(state: LoteState, id: string): LoteState {
  return state.selectedId === id ? state : { ...state, selectedId: id }
}
