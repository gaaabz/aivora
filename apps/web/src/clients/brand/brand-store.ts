import {
  BRAND_FONTS_PATH,
  BRAND_PATH,
  BRAND_POSTS_PATH,
  type BrandAction,
  type BrandFont,
  type BrandPost,
  type BrandSheet,
  POST_OUTCOMES,
  type PostOutcome,
  parseBrandSheet,
} from "@aivora/contracts"
import { useSyncExternalStore } from "react"

import { askBackend } from "@/media/library-api"

export interface BrandState {
  readonly sheet?: BrandSheet
  readonly message?: string
  readonly busy: boolean
}

interface Snapshot {
  readonly open: string | null
  readonly sheets: ReadonlyMap<string, BrandState>
  readonly files: readonly File[]
}

const IDLE: BrandState = { busy: false }
const UNREADABLE = "No se pudo leer la marca. Inténtalo de nuevo."

let snapshot: Snapshot = { open: null, sheets: new Map(), files: [] }
const listeners = new Set<() => void>()

function publish(change: Partial<Snapshot>): void {
  snapshot = { ...snapshot, ...change }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const current = (): Snapshot => snapshot

export function useBrands(): Snapshot {
  return useSyncExternalStore(subscribe, current, current)
}

export function useBrand(clientId: string): BrandState {
  return useBrands().sheets.get(clientId) ?? IDLE
}

export function openBrand(clientId: string | null): void {
  publish({ open: clientId })
}

export function offerFiles(files: readonly File[]): void {
  publish({ files })
}

export function takeFiles(): File[] {
  const files = [...snapshot.files]
  if (files.length > 0) publish({ files: [] })
  return files
}

export function withAnswer(before: BrandState, answer: unknown): BrandState {
  const { sheet: raw, message } = (answer ?? {}) as { sheet?: unknown; message?: unknown }
  const sheet = parseBrandSheet(raw)
  const kept = before.sheet === undefined ? {} : { sheet: before.sheet }
  if (sheet === undefined) {
    return { ...kept, busy: false, message: typeof message === "string" ? message : UNREADABLE }
  }
  const old = before.sheet !== undefined && before.sheet.revision > sheet.revision
  return old ? { ...kept, busy: false } : { sheet, busy: false }
}

async function request(
  clientId: string,
  path: string,
  init?: RequestInit,
): Promise<{ readonly ok: boolean; readonly answer: unknown }> {
  const set = (state: BrandState): void =>
    publish({ sheets: new Map(snapshot.sheets).set(clientId, state) })
  const { message: _message, ...before } = snapshot.sheets.get(clientId) ?? IDLE
  set({ ...before, busy: true })
  let answer: unknown
  let ok = false
  try {
    const response = await askBackend(path, init)
    ok = response.ok
    answer = await response.json()
  } catch {
    answer = { message: "No se pudo contactar con Aivora." }
  }
  set(withAnswer(snapshot.sheets.get(clientId) ?? IDLE, answer))
  return { ok, answer }
}

async function ask(clientId: string, path: string, init?: RequestInit): Promise<boolean> {
  return (await request(clientId, path, init)).ok
}

export type PostAnswer =
  | { readonly ok: true; readonly outcome: PostOutcome }
  | { readonly ok: false; readonly message: string }

export async function saveBrandPost({ clientId, value, image }: BrandPost): Promise<PostAnswer> {
  const { ok, answer } = await request(clientId, BRAND_POSTS_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ clientId, ...value, image }),
  })
  const { outcome, message } = (answer ?? {}) as { outcome?: unknown; message?: unknown }
  const known = POST_OUTCOMES.find((candidate) => candidate === outcome)
  return ok && known !== undefined
    ? { ok: true, outcome: known }
    : { ok: false, message: typeof message === "string" ? message : "No se pudo guardar." }
}

export function loadBrand(clientId: string): Promise<boolean> {
  return ask(clientId, `${BRAND_PATH}?${new URLSearchParams({ client: clientId })}`)
}

export async function changeBrand(clientId: string, action: BrandAction): Promise<boolean> {
  const revision = snapshot.sheets.get(clientId)?.sheet?.revision
  if (revision === undefined) return false
  const saved = await ask(clientId, BRAND_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ clientId, revision, action }),
  })
  if (saved) return true
  const message = snapshot.sheets.get(clientId)?.message
  await loadBrand(clientId)
  const state = snapshot.sheets.get(clientId) ?? IDLE
  publish({
    sheets: new Map(snapshot.sheets).set(clientId, {
      ...state,
      ...(message === undefined ? {} : { message }),
    }),
  })
  return false
}

export function addBrandFont(clientId: string, file: File): Promise<boolean> {
  const query = new URLSearchParams({ client: clientId, name: file.name })
  return ask(clientId, `${BRAND_FONTS_PATH}?${query}`, { method: "POST", body: file })
}

const letters = new Map<string, Promise<string>>()

export function loadLetter(clientId: string, { id, weight, style }: BrandFont): Promise<string> {
  const known = letters.get(id)
  if (known !== undefined) return known
  const family = `brand ${id}`
  const loading = (async () => {
    const query = new URLSearchParams({ client: clientId, id })
    const response = await askBackend(`${BRAND_FONTS_PATH}?${query}`)
    if (!response.ok) throw new Error("the font is not available")
    document.fonts.add(
      await new FontFace(family, await response.arrayBuffer(), { weight, style }).load(),
    )
    return family
  })()
  letters.set(id, loading)
  loading.catch(() => letters.delete(id))
  return loading
}
