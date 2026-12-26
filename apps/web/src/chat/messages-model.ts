import type {
  ChatRow,
  CommandRow,
  PlanRow,
  ReasoningRow,
  ToolCallRow,
  WorkState,
} from "./model/rows"

export const USER_BUBBLE =
  "group-[.is-user]:rounded-[14px_14px_4px_14px] group-[.is-user]:border group-[.is-user]:border-line-1 group-[.is-user]:bg-surface-selected group-[.is-user]:px-4 group-[.is-user]:py-3 text-sm leading-relaxed text-pretty"

export type WorkStepKind = "para" | "tool" | "zap" | "thought" | "cmd" | "plan"

export interface WorkStep {
  readonly kind: WorkStepKind
  readonly text: string
  readonly strong: boolean
  readonly detail: readonly string[]
  readonly state: WorkState | null
}

export interface UserChatMessage {
  readonly kind: "user"
  readonly id: string
  readonly text: string
  readonly attachments: readonly string[]
}

export interface AgentChatMessage {
  readonly kind: "agent"
  readonly id: string
  readonly text: string
  readonly streaming: boolean
  readonly work: string | null
  readonly workOpen: boolean
  readonly steps: readonly WorkStep[]
}

export interface TypingChatMessage {
  readonly kind: "typing"
  readonly id: string
  readonly text: string
}

export type ChatMessage = UserChatMessage | AgentChatMessage | TypingChatMessage

export const LIVE_TYPING_TEXT = "Escribiendo…"
export const LIVE_WORKING_TEXT = "Trabajando…"

const PLAN_STATUS_LABEL: Readonly<Record<string, string>> = {
  completed: "completado",
  in_progress: "en curso",
  pending: "pendiente",
}

export function workStep(
  kind: WorkStepKind,
  text: string,
  options: {
    readonly strong?: boolean
    readonly detail?: readonly string[]
    readonly state?: WorkState | null
  } = {},
): WorkStep {
  return {
    kind,
    text,
    strong: options.strong ?? false,
    detail: options.detail ?? [],
    state: options.state ?? null,
  }
}

function toolStep(row: ToolCallRow): WorkStep {
  const detail: string[] = []
  if (row.output !== null && row.output.trim() !== "") detail.push(row.output.trim())
  if (row.fileChange !== null) {
    const { path, additions, deletions } = row.fileChange
    detail.push(`${path} (+${additions} -${deletions})`)
  }
  return workStep("tool", row.title, { detail, state: row.state })
}

function commandStep(row: CommandRow): WorkStep {
  const detail: string[] = []
  if (row.output.trim() !== "") detail.push(row.output.trim())
  if (row.exitCode !== null) detail.push(`Código de salida ${row.exitCode}`)
  return workStep("cmd", row.command, { detail, state: row.state })
}

function thoughtStep(row: ReasoningRow): WorkStep | null {
  const text = row.text.trim()
  if (text === "") return null
  const first = text.split("\n")[0] ?? text
  const detail = text.split(/\n{2,}/).map((paragraph) => paragraph.trim())
  return workStep("thought", first.trim(), {
    detail,
    state: row.state === "streaming" ? "updated" : null,
  })
}

function planStep(row: PlanRow): WorkStep | null {
  if (row.entries.length === 0) return null
  const detail = row.entries.map(
    (entry) => `${entry.content} · ${PLAN_STATUS_LABEL[entry.status] ?? entry.status}`,
  )
  return workStep("plan", `Plan de ${row.entries.length} pasos`, { detail })
}

function stepOf(row: ChatRow): WorkStep | null {
  switch (row.kind) {
    case "tool-call":
      return toolStep(row)
    case "command":
      return commandStep(row)
    case "reasoning":
      return thoughtStep(row)
    case "plan":
      return planStep(row)
    default:
      return null
  }
}

const isActive = (step: WorkStep): boolean => step.state === "started" || step.state === "updated"

function workLabel(steps: readonly WorkStep[]): string | null {
  if (steps.length === 0) return null
  if (steps.some(isActive)) return LIVE_WORKING_TEXT
  const count = steps.filter((step) => step.kind !== "para").length
  return `Trabajó en ${count} ${count === 1 ? "paso" : "pasos"}`
}

export function messagesFromRows(rows: readonly ChatRow[]): readonly ChatMessage[] {
  const messages: ChatMessage[] = []
  let pending: WorkStep[] = []
  let pendingId = ""

  const flushPending = (): void => {
    if (pending.length === 0) return
    const active = pending.some(isActive)
    messages.push({
      kind: "agent",
      id: `work:${pendingId}`,
      text: "",
      streaming: active,
      work: workLabel(pending),
      workOpen: active,
      steps: pending,
    })
    pending = []
  }

  for (const row of rows) {
    if (row.kind === "user-message") {
      flushPending()
      messages.push({ kind: "user", id: row.id, text: row.text, attachments: [] })
    } else if (row.kind === "assistant-message") {
      const steps = pending
      pending = []
      messages.push({
        kind: "agent",
        id: row.id,
        text: row.text,
        streaming: row.state === "streaming",
        work: workLabel(steps),
        workOpen: steps.some(isActive),
        steps,
      })
    } else {
      const step = stepOf(row)
      if (step !== null) {
        if (pending.length === 0) pendingId = row.id
        pending.push(step)
      }
    }
  }
  flushPending()
  const last = messages.at(-1)
  if (last?.kind === "user") {
    messages.push({ kind: "typing", id: `typing:${last.id}`, text: LIVE_TYPING_TEXT })
  }
  return messages
}
