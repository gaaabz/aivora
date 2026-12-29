export type View = "chat" | "content" | "library" | "tasks"

export interface ViewDefinition {
  readonly id: View
  readonly label: string
}

export const VIEWS: readonly ViewDefinition[] = [
  { id: "chat", label: "Chat" },
  { id: "content", label: "Contenido" },
  { id: "library", label: "Gráficas" },
  { id: "tasks", label: "Tareas" },
]

export const DEFAULT_VIEW: View = "chat"
