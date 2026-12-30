import {
  type CommandProvider,
  type MentionCommand,
  type MentionFile,
  type PromptReference,
  type ReferenceTarget,
  rankMatches,
  usedReferences,
} from "@aivora/contracts"

import type { SkillEntry } from "@/settings/skill-library"

export interface ComposerTrigger {
  readonly kind: "file" | "command"
  readonly token: string
  readonly start: number
}

export function detectTrigger(text: string, cursor: number): ComposerTrigger | null {
  let start = cursor
  while (start > 0 && !/\s/.test(text[start - 1] ?? "")) start -= 1
  if (text[start] === "(" && text[start + 1] === "@") start += 1
  const token = text.slice(start, cursor)
  if (/^@[^@]*$/.test(token)) return { kind: "file", token, start }
  return /^\/[^/\\]*$/.test(token) ? { kind: "command", token, start } : null
}

export type AppCommand = "new-chat" | "model" | "attach"

export type MenuItem = {
  readonly key: string
  readonly name: string
  readonly description: string
} & (
  | { readonly kind: "app"; readonly command: AppCommand }
  | { readonly kind: "file"; readonly file: MentionFile; readonly target: ReferenceTarget }
  | { readonly kind: "skill" | "command"; readonly target: ReferenceTarget }
)

export interface MenuGroup {
  readonly key: string
  readonly label: string
  readonly items: readonly MenuItem[]
}

const FILE_TYPES: Readonly<Record<MentionFile["type"], string>> = {
  image: "Imagen",
  video: "Vídeo",
  audio: "Audio",
  document: "Archivo",
}

export const PROVIDER_NAMES: Readonly<Record<CommandProvider, string>> = {
  claude: "Claude Code",
  codex: "Codex",
}

function placeOf({ target }: MentionFile): string {
  if (target.kind === "library") return "Biblioteca"
  const end = target.path.lastIndexOf("/")
  return end < 0 ? "Carpeta del cliente" : target.path.slice(0, end)
}

export function fileGroups(files: readonly MentionFile[]): readonly MenuGroup[] {
  const items = files.map(
    (file): MenuItem => ({
      kind: "file",
      key: JSON.stringify(file.target),
      name: file.name,
      description: `${FILE_TYPES[file.type]} · ${placeOf(file)}`,
      file,
      target: file.target,
    }),
  )
  return items.length === 0 ? [] : [{ key: "files", label: "Archivos del cliente", items }]
}

export interface CommandSources {
  readonly search: string
  readonly atStart: boolean
  readonly hasModel: boolean
  readonly skills: readonly SkillEntry[]
  readonly provider: CommandProvider | undefined
  readonly commands: readonly MentionCommand[]
}

function appItems(hasModel: boolean): readonly MenuItem[] {
  const item = (command: AppCommand, name: string, description: string): MenuItem => ({
    kind: "app",
    key: `app:${command}`,
    command,
    name,
    description,
  })
  return [
    item("new-chat", "Nuevo chat", "Abre una conversación nueva"),
    ...(hasModel ? [item("model", "Cambiar modelo", "Elige el modelo de esta conversación")] : []),
    item("attach", "Adjuntar", "Añade archivos de este equipo al mensaje"),
  ]
}

export function commandGroups({
  search,
  atStart,
  hasModel,
  skills,
  provider,
  commands,
}: CommandSources): readonly MenuGroup[] {
  const groups: MenuGroup[] = [
    { key: "app", label: "Comandos de Aivora", items: atStart ? appItems(hasModel) : [] },
    {
      key: "skills",
      label: "Skills de Aivora",
      items: skills.map(({ id, name, purpose }) => ({
        kind: "skill",
        key: `skill:${id}`,
        name,
        description: purpose,
        target: { kind: "skill", id },
      })),
    },
  ]
  if (provider !== undefined && (atStart || provider === "codex")) {
    groups.push({
      key: "provider",
      label: PROVIDER_NAMES[provider],
      items: commands.map(({ name, description }) => ({
        kind: "command",
        key: `command:${name}`,
        name,
        description,
        target: { kind: "command", provider, name },
      })),
    })
  }
  return groups
    .map((group) => ({ ...group, items: rankMatches(group.items, search, (item) => item) }))
    .filter(({ items }) => items.length > 0)
}

function sameTarget({ label: _, ...reference }: PromptReference, target: ReferenceTarget): boolean {
  const known = reference as Readonly<Record<string, unknown>>
  return Object.entries(target).every(([key, value]) => known[key] === value)
}

function labelFor(
  sign: string,
  name: string,
  target: ReferenceTarget,
  references: readonly PromptReference[],
): string {
  const label = `${sign}${name.replace(/\s+/g, " ").trim()}`
  for (let count = 1; ; count += 1) {
    const candidate = count === 1 ? label : `${label} (${count})`
    const taken = references.find((reference) => reference.label === candidate)
    if (taken === undefined || sameTarget(taken, target)) return candidate
  }
}

export interface Draft {
  readonly text: string
  readonly references: readonly PromptReference[]
}

export function withoutTrigger(text: string, { start, token }: ComposerTrigger): string {
  return text.slice(0, start) + text.slice(start + token.length)
}

export function withReference(
  { text, references }: Draft,
  trigger: ComposerTrigger,
  { name, target }: { readonly name: string; readonly target: ReferenceTarget },
): Draft & { readonly cursor: number } {
  const before = text.slice(0, trigger.start)
  const after = text.slice(trigger.start + trigger.token.length).replace(/^ /, "")
  const used = usedReferences(`${before} ${after}`, references)
  const label = labelFor(trigger.kind === "file" ? "@" : "/", name, target, used)
  return {
    text: `${before}${label} ${after}`,
    references: [...used.filter((reference) => reference.label !== label), { ...target, label }],
    cursor: before.length + label.length + 1,
  }
}
