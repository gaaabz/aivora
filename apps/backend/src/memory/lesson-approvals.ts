import { randomUUID } from "node:crypto"
import { userInfo } from "node:os"
import { readRecord, setRecordAside, writeRecord } from "../database.ts"
import { InstallError } from "../managed-install.ts"
import { isRecord } from "../stored-file.ts"
import type { Observation } from "./engram-client.ts"

export interface ApprovedLesson {
  readonly id: string
  readonly memoryId: number
  readonly revision: number
  readonly type: string
  readonly title: string
  readonly text: string
  readonly author: string
  readonly approvedAt: string
}

export interface LessonApprovalsOptions {
  readonly dir?: string
  readonly author?: string
  readonly now?: () => number
}

const TEXT_FIELDS = ["id", "type", "title", "text", "author", "approvedAt"] as const

function isApprovedLesson(value: unknown): value is ApprovedLesson {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value.memoryId) &&
    Number.isSafeInteger(value.revision) &&
    TEXT_FIELDS.every((field) => typeof value[field] === "string")
  )
}

function systemUser(): string {
  try {
    return userInfo().username
  } catch {
    return "Persona de este equipo"
  }
}

export function approvalsKey(project: string): string {
  return `memory/approved/${project}.json`
}

export function isCurrent(lesson: ApprovedLesson, observation: Observation): boolean {
  return (
    lesson.revision === observation.revision_count &&
    lesson.title === observation.title &&
    lesson.text === observation.content
  )
}

export class LessonApprovals {
  readonly #dir: string | undefined
  readonly #author: string
  readonly #now: () => number

  constructor({ dir, author = systemUser(), now = Date.now }: LessonApprovalsOptions) {
    this.#dir = dir
    this.#author = author
    this.#now = now
  }

  list(project: string): readonly ApprovedLesson[] {
    if (this.#dir === undefined) return []
    const key = approvalsKey(project)
    const stored = readRecord(this.#dir, key)
    if (stored === undefined) return []
    const { version, lessons } = stored
    if (version === 1 && Array.isArray(lessons) && lessons.every(isApprovedLesson)) return lessons
    setRecordAside(this.#dir, key, "not a valid list of approved lessons")
    return []
  }

  approve(project: string, observation: Observation): void {
    const lessons = this.list(project)
    const previous = lessons.find(({ memoryId }) => memoryId === observation.id)
    if (previous !== undefined && isCurrent(previous, observation)) return
    this.#save(project, [
      ...lessons.filter((lesson) => lesson !== previous),
      {
        id: previous?.id ?? randomUUID(),
        memoryId: observation.id,
        revision: observation.revision_count,
        type: observation.type,
        title: observation.title,
        text: observation.content,
        author: this.#author,
        approvedAt: new Date(this.#now()).toISOString(),
      },
    ])
  }

  remove(project: string, memoryId?: number): void {
    const lessons = this.list(project)
    const kept =
      memoryId === undefined ? [] : lessons.filter((lesson) => lesson.memoryId !== memoryId)
    if (kept.length < lessons.length) this.#save(project, kept)
  }

  #save(project: string, lessons: readonly ApprovedLesson[]): void {
    const body = JSON.stringify({ version: 1, lessons })
    if (this.#dir === undefined || !writeRecord(this.#dir, approvalsKey(project), body)) {
      throw new InstallError("No se pudo guardar el cambio en el disco.")
    }
  }
}
