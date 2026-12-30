import { isClientId } from "./client.ts"
import { isMediaId } from "./lote.ts"
import type { StoredMime } from "./media.ts"

export const MENTION_FILES_PATH = "/mentions/files"
export const MENTION_COMMANDS_PATH = "/mentions/commands"

export type CommandProvider = "claude" | "codex"

export type FileTarget =
  | { readonly kind: "library"; readonly clientId: string; readonly id: string }
  | { readonly kind: "folder"; readonly clientId: string; readonly path: string }

export type ReferenceTarget =
  | FileTarget
  | { readonly kind: "skill"; readonly id: string }
  | { readonly kind: "command"; readonly provider: CommandProvider; readonly name: string }

export type PromptReference = ReferenceTarget & { readonly label: string }

export interface MentionFile {
  readonly name: string
  readonly type: "image" | "video" | "audio" | "document"
  readonly target: FileTarget
  readonly mime?: StoredMime
}

export interface MentionFiles {
  readonly files: readonly MentionFile[]
  readonly partial: boolean
}

export interface MentionCommand {
  readonly name: string
  readonly description: string
}

export const REFERENCE_LIMITS = {
  count: 20,
  label: 300,
  path: 2048,
  id: 200,
  results: 50,
} as const

const COMMAND_NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_:.-]*$/u

function isText(value: unknown, most: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= most
}

export function isCommandName(value: unknown): value is string {
  return isText(value, REFERENCE_LIMITS.id) && COMMAND_NAME.test(value)
}

function parseTarget(fields: Record<string, unknown>): ReferenceTarget | undefined {
  const { kind, clientId, id, path, provider, name } = fields
  switch (kind) {
    case "library":
      return isClientId(clientId) && isMediaId(id) ? { kind, clientId, id } : undefined
    case "folder":
      return isClientId(clientId) && isText(path, REFERENCE_LIMITS.path)
        ? { kind, clientId, path }
        : undefined
    case "skill":
      return isText(id, REFERENCE_LIMITS.id) ? { kind, id } : undefined
    case "command":
      return (provider === "claude" || provider === "codex") && isCommandName(name)
        ? { kind, provider, name }
        : undefined
    default:
      return undefined
  }
}

function parseReference(value: unknown): PromptReference | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const fields = value as Record<string, unknown>
  const { label } = fields
  const target = parseTarget(fields)
  if (target === undefined || !isText(label, REFERENCE_LIMITS.label)) return undefined
  const sign = target.kind === "library" || target.kind === "folder" ? "@" : "/"
  return label.length > 1 && label.startsWith(sign) ? { ...target, label } : undefined
}

export function parsePromptReferences(value: unknown): readonly PromptReference[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > REFERENCE_LIMITS.count) return undefined
  const parsed = value.map(parseReference).filter((reference) => reference !== undefined)
  const labels = new Set(parsed.map(({ label }) => label))
  return parsed.length === value.length && labels.size === parsed.length ? parsed : undefined
}

export type PromptPart = string | PromptReference

const OPENS = /[\s([{"'«¿¡]/
const CONTINUES = /[\p{L}\p{N}_-]/u

export function splitReferences(
  text: string,
  references: readonly PromptReference[],
): readonly PromptPart[] {
  const longest = [...references].sort((a, b) => b.label.length - a.label.length)
  const parts: PromptPart[] = []
  let plain = 0
  let index = 0
  while (longest.length > 0 && index < text.length) {
    const opens = index === 0 || OPENS.test(text[index - 1] ?? "") || index === plain
    const found = opens
      ? longest.find(
          ({ label }) =>
            text.startsWith(label, index) &&
            !CONTINUES.test(String.fromCodePoint(text.codePointAt(index + label.length) ?? 32)),
        )
      : undefined
    if (found === undefined) {
      index += 1
      continue
    }
    if (index > plain) parts.push(text.slice(plain, index))
    parts.push(found)
    index += found.label.length
    plain = index
  }
  if (plain < text.length) parts.push(text.slice(plain))
  return parts
}

export function usedReferences(
  text: string,
  references: readonly PromptReference[],
): readonly PromptReference[] {
  const parts = splitReferences(text, references)
  return references.filter((reference) => parts.includes(reference))
}
