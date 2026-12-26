import type { TodoStepStatus } from "@aivora/contracts"

export const PLAN_PREVIEW_LINES = 8
export const PLAN_FILENAME = "plan.md"
export const COPY_LABEL = "Copiar al portapapeles"
export const COPIED_LABEL = "¡Copiado!"
export const COPY_FAILED_MESSAGE = "No se pudo copiar el plan"
export const COPIED_RESET_MS = 2000

export type CopyOutcome = "copied" | "unavailable"

export interface PlanClipboard {
  readonly writeText: (text: string) => Promise<void>
}

export interface PlanDownload {
  readonly filename: string
  readonly blob: Blob
}

export function isPlanCollapsible(markdown: string): boolean {
  return markdown.split("\n").length > PLAN_PREVIEW_LINES
}

export function planPreview(markdown: string, expanded: boolean): string {
  if (expanded || !isPlanCollapsible(markdown)) return markdown
  return markdown.split("\n").slice(0, PLAN_PREVIEW_LINES).join("\n")
}

export function planToggleLabel(expanded: boolean): string {
  return expanded ? "Contraer plan" : "Expandir plan"
}

export async function copyPlan(
  markdown: string,
  clipboard: PlanClipboard | undefined,
): Promise<CopyOutcome> {
  if (clipboard === undefined) return "unavailable"
  try {
    await clipboard.writeText(markdown)
    return "copied"
  } catch {
    return "unavailable"
  }
}

export function planDownload(markdown: string): PlanDownload {
  return {
    filename: PLAN_FILENAME,
    blob: new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
  }
}

export function downloadPlan(markdown: string): void {
  const { filename, blob } = planDownload(markdown)
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

const TODO_LABELS: Readonly<Record<TodoStepStatus, string>> = {
  pending: "Pendiente",
  running: "En curso",
  completed: "Completado",
}

export function todoStatusLabel(status: TodoStepStatus): string {
  return TODO_LABELS[status]
}
