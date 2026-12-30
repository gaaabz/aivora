import { isMemoryAction, parseMemoryEntriesRequest } from "@aivora/contracts"
import type { AuditLog } from "../audit-log.ts"
import type { RouteAnswer } from "../harness-routes.ts"
import { memoryEntries } from "./client-memory.ts"
import { RELEASE_REDIRECT_HOSTS } from "./engram-release.ts"
import type { LessonApprovals } from "./lesson-approvals.ts"
import type { MemoryService } from "./memory-service.ts"

export const MEMORY_PATH = "/memory"
export const MEMORY_ENTRIES_PATH = "/memory/entries"
export const MEMORY_OBSIDIAN_PATH = "/memory/obsidian"
export const MAX_MEMORY_REQUEST_BYTES = 32 * 1024

export interface MemorySurface {
  readonly service: MemoryService
  readonly approvals: LessonApprovals
  readonly audit: AuditLog
}

export function answerMemoryStatus({ service }: MemorySurface): RouteAnswer {
  return { status: 200, body: JSON.stringify(service.status()) }
}

function parsed(rawBody: string): Readonly<Record<string, unknown>> {
  try {
    return (JSON.parse(rawBody) as Record<string, unknown> | null) ?? {}
  } catch {
    return {}
  }
}

function malformed(message: string): RouteAnswer {
  return { status: 400, body: JSON.stringify({ error: "malformed_request", message }) }
}

export async function answerMemoryEntries(
  { service, approvals }: MemorySurface,
  rawBody: string,
): Promise<RouteAnswer> {
  const request = parseMemoryEntriesRequest(parsed(rawBody))
  if (request === undefined) return malformed("Esta petición a la memoria no es válida.")
  return { status: 200, body: JSON.stringify(await memoryEntries(service, approvals, request)) }
}

export async function answerObsidianFolder(
  surface: MemorySurface,
  rawBody: string,
): Promise<RouteAnswer> {
  const { folder } = parsed(rawBody)
  if (folder !== null && typeof folder !== "string") return malformed("La carpeta no es válida.")
  const failure = await surface.service.setObsidianFolder(folder?.trim())
  return failure === undefined ? answerMemoryStatus(surface) : malformed(failure)
}

export async function answerMemoryAction(
  surface: MemorySurface,
  rawBody: string,
): Promise<RouteAnswer> {
  const { service, audit } = surface
  const { action } = parsed(rawBody)
  if (!isMemoryAction(action)) return malformed("Esta acción de la memoria no existe.")
  const { latest, engram } = service.status()
  const installs = engram?.usable === true ? engram.version : undefined
  if (action === "decline") await service.decline()
  else if (action === "look") service.look()
  else if (action === "check") service.check()
  else if (service[action]() && action !== "repair") {
    audit.append({
      event: "capability.consent",
      id: "memory",
      version: action === "update" ? (latest ?? service.version) : (installs ?? service.version),
      permissions: {
        "net.hosts": ["api.github.com", "github.com", ...RELEASE_REDIRECT_HOSTS],
        "process.spawn": true,
      },
      actor: "user",
    })
  }
  return answerMemoryStatus(surface)
}
