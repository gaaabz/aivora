import type { Client, ClientDraft, MemoryLessonEdit } from "@aivora/contracts"
import { useSyncExternalStore } from "react"

import type { ClientSectionId } from "@/settings/settings-nav"

export interface ClientFields {
  readonly name: string
  readonly initials: string
  readonly color: string
  readonly brandNotes: string
  readonly folder: string
  readonly facebookAccount: string
  readonly instagramAccount: string
}

export type ClientEdits = Partial<ClientFields> & Pick<ClientDraft, "unlinkMetaPage">

export type LessonEdits = ReadonlyMap<number, MemoryLessonEdit>

export interface ClientWork {
  readonly edits: ClientEdits
  readonly lessons: LessonEdits
}

const NO_WORK: ClientWork = { edits: {}, lessons: new Map() }

const FIELD_SECTIONS: Readonly<Record<keyof ClientEdits, ClientSectionId>> = {
  name: "general",
  initials: "general",
  color: "general",
  folder: "general",
  brandNotes: "brand",
  facebookAccount: "accounts",
  instagramAccount: "accounts",
  unlinkMetaPage: "accounts",
}

let works: ReadonlyMap<string, ClientWork> = new Map()
const listeners = new Set<() => void>()

function update(clientId: string, change: (work: ClientWork) => Partial<ClientWork>): void {
  const work = works.get(clientId) ?? NO_WORK
  works = new Map(works).set(clientId, { ...work, ...change(work) })
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const current = (): ReadonlyMap<string, ClientWork> => works

export function useClientWorks(): ReadonlyMap<string, ClientWork> {
  return useSyncExternalStore(subscribe, current, current)
}

export function useClientWork(clientId: string): ClientWork {
  return useClientWorks().get(clientId) ?? NO_WORK
}

export function fieldsOf(client: Client): ClientFields {
  return {
    name: client.name,
    initials: client.initials,
    color: client.color,
    brandNotes: client.brandNotes,
    folder: client.folder ?? "",
    facebookAccount: client.metaPageName ?? client.facebookAccount ?? "",
    instagramAccount: client.instagramAccount ?? "",
  }
}

function differing(edits: ClientEdits, from: ClientEdits): ClientEdits {
  return Object.fromEntries(
    Object.entries(edits).filter(([key, value]) => from[key as keyof ClientEdits] !== value),
  )
}

export function editClient(client: Client, change: ClientEdits): void {
  update(client.id, ({ edits }) => ({
    edits: differing({ ...edits, ...change }, fieldsOf(client)),
  }))
}

export function settleClient(clientId: string, saved: ClientEdits): void {
  update(clientId, ({ edits }) => ({ edits: differing(edits, saved) }))
}

export function discardClient(clientId: string): void {
  update(clientId, () => ({ edits: {} }))
}

export function editLesson(
  clientId: string,
  lessonId: number,
  edit: MemoryLessonEdit | undefined,
): void {
  update(clientId, ({ lessons }) => {
    const next = new Map(lessons)
    if (edit === undefined) next.delete(lessonId)
    else next.set(lessonId, edit)
    return { lessons: next }
  })
}

export function discardLessons(clientId: string): void {
  update(clientId, () => ({ lessons: NO_WORK.lessons }))
}

export function draftOf(client: Client, edits: ClientEdits): ClientDraft {
  return { id: client.id, ...fieldsOf(client), ...edits }
}

export function hasEdits({ edits }: ClientWork): boolean {
  return Object.keys(edits).length > 0
}

export function unfinishedSections(work: ClientWork | undefined): ReadonlySet<ClientSectionId> {
  if (work === undefined) return new Set()
  const sections = Object.keys(work.edits).map((key) => FIELD_SECTIONS[key as keyof ClientEdits])
  return new Set(work.lessons.size === 0 ? sections : [...sections, "memory"])
}
