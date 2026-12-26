import type { BrandStore } from "../brand/brand-store.ts"
import type { Browsing } from "../browsing/browsing.ts"
import type { DesignStudio } from "../designs/design-studio.ts"
import type { ImageStudio } from "../images/image-studio.ts"
import type { LibraryStore } from "../library/library-store.ts"
import type { LotesStore } from "../lotes/lotes-store.ts"
import type { TasksStore } from "../tasks/tasks-store.ts"
import type { VideoStudio } from "../videos/video-studio.ts"
import type { RecreationTries } from "./recreation.ts"

export type Fields = Readonly<Record<string, unknown>>

export interface ToolSchema {
  readonly type: string | readonly string[]
  readonly description?: string
  readonly enum?: readonly string[]
  readonly properties?: Readonly<Record<string, ToolSchema>>
  readonly required?: readonly string[]
  readonly additionalProperties?: false
  readonly items?: ToolSchema
  readonly minItems?: number
  readonly maxItems?: number
}

export interface AgentToolDefinition {
  readonly name: string
  readonly description: string
  readonly inputSchema: ToolSchema
}

export interface AgentToolScope {
  readonly threadId: string
  readonly clientId: string
  readonly lotes: LotesStore
  readonly tasks: TasksStore
  readonly runId?: string | undefined
  readonly images: ImageStudio
  readonly videos: VideoStudio
  readonly designs: DesignStudio
  readonly library: Pick<
    LibraryStore,
    | "list"
    | "attached"
    | "saveAttached"
    | "webImages"
    | "saveFromWeb"
    | "recreations"
    | "keepRecreation"
    | "remove"
    | "made"
  >
  readonly brand: BrandStore
  readonly seen: Set<string>
  readonly made: Set<string>
  readonly recreations: Map<string, RecreationTries>
  readonly browsing: Browsing
  readonly signal: AbortSignal
}

export interface AgentTool extends AgentToolDefinition {
  run(input: Fields, scope: AgentToolScope): unknown
}

export class AgentToolError extends Error {
  readonly code: string
  readonly field: string | undefined

  constructor(code: string, message: string, field?: string) {
    super(message)
    this.code = code
    this.field = field
  }
}

export const INSTALL_WAIT_NOTE =
  "If a program is not installed, Aivora offers it to the person in the chat and this same call waits, sometimes many minutes, and then goes on by itself. If it is still running, keep waiting for its result: do not end your answer, call it again or send the person to the settings."

export class ToolPreview {
  readonly result: unknown
  readonly image: Buffer

  constructor(result: unknown, image: Buffer) {
    this.result = result
    this.image = image
  }
}

export function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
