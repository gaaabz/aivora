import type { SuitePart, UserInputAnswers, UserQuestion } from "@aivora/contracts"
import { BrandError, type BrandStore } from "../brand/brand-store.ts"
import type { Browsing } from "../browsing/browsing.ts"
import type { DesignStudio } from "../designs/design-studio.ts"
import type { ImageStudio } from "../images/image-studio.ts"
import { isPng } from "../images/png.ts"
import { LibraryError, type LibraryStore } from "../library/library-store.ts"
import { type LotesStore, LotesStoreError } from "../lotes/lotes-store.ts"
import { answerMemoryFailure, type Memories } from "../memory/client-memory.ts"
import { type TasksStore, TasksStoreError } from "../tasks/tasks-store.ts"
import type { VideoStudio } from "../videos/video-studio.ts"
import {
  type AgentTool,
  type AgentToolDefinition,
  AgentToolError,
  type AgentToolScope,
  type Fields,
  isFields,
  ToolPreview,
  type ToolSchema,
} from "./agent-tool.ts"
import { ASK_TOOL } from "./ask-tool.ts"
import { BRAND_TOOLS } from "./brand-tools.ts"
import { BROWSING_TOOLS } from "./browsing-tools.ts"
import { DESIGN_TOOLS } from "./design-tools.ts"
import { IMAGE_TOOLS } from "./image-tools.ts"
import { createInstallWait, type InstallWaitOptions, missingPart } from "./install-wait.ts"
import { LIBRARY_TOOLS } from "./library-tools.ts"
import { LOTE_TOOLS } from "./lote-tools.ts"
import { MEMORY_TOOLS } from "./memory-tools.ts"
import { POST_SKILL_TOOL } from "./post-skill-tool.ts"
import { PREPARE_PIECE } from "./prepare-tool.ts"
import { requireCorrected } from "./recreation.ts"
import { TASK_TOOLS } from "./task-tools.ts"
import { VIDEO_SKILL_TOOL } from "./video-skill-tool.ts"
import { VIDEO_TOOLS } from "./video-tools.ts"

export interface AgentToolResult {
  readonly ok: boolean
  readonly text: string
  readonly preview?: string
  readonly previewMime?: "image/png"
}

export interface AgentTools {
  readonly definitions: readonly AgentToolDefinition[]
  readonly ownsMemory?: boolean
  call(threadId: string, name: string, input: unknown): Promise<AgentToolResult>
  cancel(threadId: string): void
}

export interface AgentToolsOptions {
  readonly lotes: LotesStore
  readonly tasks: TasksStore
  readonly images: ImageStudio
  readonly videos: VideoStudio
  readonly memories?: Memories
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
  readonly browsing: Browsing
  readonly clientOf: (threadId: string) => string | undefined
  readonly runOf?: (threadId: string) => string | undefined
  readonly ask: (
    threadId: string,
    questions: readonly UserQuestion[],
    signal: AbortSignal,
  ) => Promise<UserInputAnswers | null>
  readonly installTiming?: InstallWaitOptions["timing"]
}

export const NO_CLIENT_MESSAGE =
  "Esta conversación no tiene cliente, así que aquí no se pueden guardar ni leer lotes o tareas. Pide a la persona que empiece una conversación nueva con un cliente elegido."

const TOOLS: readonly AgentTool[] = [
  PREPARE_PIECE,
  ...LOTE_TOOLS,
  ...LIBRARY_TOOLS,
  ...BRAND_TOOLS,
  ...DESIGN_TOOLS,
  POST_SKILL_TOOL,
  ...IMAGE_TOOLS,
  VIDEO_SKILL_TOOL,
  ...VIDEO_TOOLS,
  ...TASK_TOOLS,
  ...BROWSING_TOOLS,
]

function unknownField(input: unknown, schema: ToolSchema, path = ""): string | undefined {
  if (Array.isArray(input)) {
    const { items } = schema
    if (items === undefined) return undefined
    for (const [index, entry] of input.entries()) {
      const found = unknownField(entry, items, `${path}[${index}]`)
      if (found !== undefined) return found
    }
    return undefined
  }
  const { properties } = schema
  if (!isFields(input) || properties === undefined) return undefined
  for (const [key, value] of Object.entries(input)) {
    const at = path === "" ? key : `${path}.${key}`
    const property = Object.hasOwn(properties, key) ? properties[key] : undefined
    if (property === undefined) return at
    const found = unknownField(value, property, at)
    if (found !== undefined) return found
  }
  return undefined
}

function fieldsOf(input: unknown, schema: ToolSchema): Fields {
  const fields = input ?? {}
  if (!isFields(fields)) {
    throw new AgentToolError("malformed_request", "La entrada debe ser un objeto.")
  }
  const extra = unknownField(fields, schema)
  if (extra !== undefined) {
    throw new AgentToolError("malformed_request", "Este campo no se admite. Quítalo.", extra)
  }
  return fields
}

async function remember(memories: Memories, threadId: string, name: string, input: unknown) {
  const tool = MEMORY_TOOLS.find((candidate) => candidate.name === name)
  if (tool === undefined) return undefined
  const fields = fieldsOf(input, tool.inputSchema)
  try {
    return await tool.run(fields, memories.of(threadId))
  } catch (error) {
    if (error instanceof AgentToolError) throw error
    throw new AgentToolError("memory_unavailable", answerMemoryFailure(error))
  }
}

async function run(
  options: AgentToolsOptions,
  threadId: string,
  name: string,
  input: unknown,
  signal: AbortSignal,
  { seen, made, recreations }: Pick<AgentToolScope, "seen" | "made" | "recreations">,
) {
  if (options.memories?.installed()) {
    const remembered = await remember(options.memories, threadId, name, input)
    if (remembered !== undefined) return remembered
  }
  if (name === ASK_TOOL.name) {
    requireCorrected(recreations, options.runOf?.(threadId))
    return ASK_TOOL.run(fieldsOf(input, ASK_TOOL.inputSchema), {
      clientId: options.clientOf(threadId),
      images: options.images,
      ask: (questions, stop) => options.ask(threadId, questions, stop),
      signal,
    })
  }
  const tool = TOOLS.find((candidate) => candidate.name === name)
  if (tool === undefined) throw new AgentToolError("unknown_tool", "Esta herramienta no existe.")
  const clientId = options.clientOf(threadId)
  if (clientId === undefined) throw new AgentToolError("no_client", NO_CLIENT_MESSAGE)
  return tool.run(fieldsOf(input, tool.inputSchema), {
    threadId,
    clientId,
    lotes: options.lotes,
    images: options.images,
    videos: options.videos,
    designs: options.designs,
    library: options.library,
    brand: options.brand,
    seen,
    made,
    recreations,
    tasks: options.tasks,
    browsing: options.browsing,
    runId: options.runOf?.(threadId),
    signal,
  })
}

function refusal(error: unknown): Fields {
  if (error instanceof AgentToolError) {
    const { code, message, field } = error
    return { error: code, message, ...(field === undefined ? {} : { field }) }
  }
  return error instanceof LotesStoreError ||
    error instanceof TasksStoreError ||
    error instanceof LibraryError ||
    error instanceof BrandError
    ? { error: error.code, message: error.message }
    : { error: "tool_failed", message: "La herramienta de Aivora falló." }
}

export function createAgentTools(options: AgentToolsOptions): AgentTools {
  const running = new Map<AbortController, string>()
  const knownIn = new Map<string, Pick<AgentToolScope, "seen" | "made" | "recreations">>()
  const installs = createInstallWait({
    suite: options.videos.suite,
    ask: options.ask,
    timing: options.installTiming,
  })

  async function runInstalled(
    threadId: string,
    name: string,
    input: unknown,
    signal: AbortSignal,
    known: Parameters<typeof run>[5],
  ) {
    let waited: SuitePart | undefined
    for (;;) {
      try {
        return await run(options, threadId, name, input, signal, known)
      } catch (error) {
        const part = missingPart(error)
        if (part === undefined || part === waited) throw error
        if (options.runOf?.(threadId) === undefined) {
          throw new AgentToolError("not_running", "Esta respuesta ya terminó.")
        }
        await installs.installed(threadId, part, signal)
        waited = part
      }
    }
  }

  const ownsMemory = () => options.memories?.installed() === true
  return {
    get definitions() {
      return [ASK_TOOL, ...TOOLS, ...(ownsMemory() ? MEMORY_TOOLS : [])].map(
        ({ name, description, inputSchema }) => ({ name, description, inputSchema }),
      )
    },
    get ownsMemory() {
      return ownsMemory()
    },
    async call(threadId, name, input) {
      const controller = new AbortController()
      running.set(controller, threadId)
      const known = knownIn.get(threadId) ?? {
        seen: new Set(),
        made: new Set(),
        recreations: new Map(),
      }
      knownIn.set(threadId, known)
      try {
        const result = await runInstalled(threadId, name, input, controller.signal, known)
        return result instanceof ToolPreview
          ? {
              ok: true,
              text: JSON.stringify(result.result),
              preview: result.image.toString("base64"),
              ...(isPng(result.image) ? { previewMime: "image/png" } : {}),
            }
          : { ok: true, text: JSON.stringify(result) }
      } catch (error) {
        return { ok: false, text: JSON.stringify(refusal(error)) }
      } finally {
        running.delete(controller)
      }
    },
    cancel(threadId) {
      for (const [controller, owner] of running) {
        if (owner === threadId) {
          controller.abort(new AgentToolError("cancelled", "La persona detuvo la respuesta."))
        }
      }
      installs.forget(threadId)
      options.browsing.release(threadId)
    },
  }
}
