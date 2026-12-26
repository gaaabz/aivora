export type View = "chat" | "contenido" | "graficas" | "tareas"

export interface ViewDefinition {
  readonly id: View
  readonly label: string
}

export const VIEWS: readonly ViewDefinition[] = [
  { id: "chat", label: "Chat" },
  { id: "contenido", label: "Contenido" },
  { id: "graficas", label: "Gráficas" },
  { id: "tareas", label: "Tareas" },
]

export const DEFAULT_VIEW: View = "chat"
