import { modifierLabel } from "@/chat/dispatch-mode"
import { type GlobalPickerKey, globalPickerKey, SHORTCUT_COUNT } from "@/chat/model-picker-keys"
import { PALETTE_KEY } from "@/palette/palette-model"

export interface Shortcut {
  readonly label: string
  readonly keys: readonly string[]
}

export interface ShortcutGroup {
  readonly title: string
  readonly shortcuts: readonly Shortcut[]
}

const LETTERS = [..."abcdefghijklmnopqrstuvwxyz"]

export function pickerLetter(action: GlobalPickerKey): string {
  const letter = LETTERS.find(
    (key) =>
      globalPickerKey({ key, ctrlKey: true, metaKey: false, shiftKey: true, repeat: false }) ===
      action,
  )
  return letter?.toUpperCase() ?? ""
}

export function shortcutGroups(platform: string | undefined): readonly ShortcutGroup[] {
  const mod = modifierLabel(platform)
  return [
    {
      title: "En toda la app",
      shortcuts: [
        { label: "Buscar y navegar", keys: [mod, PALETTE_KEY.toUpperCase()] },
        { label: "Cerrar una ventana o un menú", keys: ["Esc"] },
      ],
    },
    {
      title: "Escribir",
      shortcuts: [
        { label: "Enviar mensaje", keys: ["Enter"] },
        { label: "Línea nueva", keys: ["Mayús", "Enter"] },
        {
          label: "Con Codex trabajando: encolar en vez de dirigir",
          keys: [mod, "Enter"],
        },
      ],
    },
    {
      title: "Modelo y permisos",
      shortcuts: [
        { label: "Elegir modelo", keys: [mod, "Mayús", pickerLetter("toggle")] },
        { label: "Elegir esfuerzo", keys: [mod, "Mayús", pickerLetter("effort")] },
        { label: "Cambiar permisos", keys: [mod, "Mayús", pickerLetter("permissions")] },
        {
          label: "Con el selector abierto: usar un modelo de la lista",
          keys: [mod, `1–${String(SHORTCUT_COUNT)}`],
        },
        { label: "Con el selector abierto: otro proveedor", keys: [mod, "Mayús", "↑ ↓"] },
      ],
    },
    {
      title: "Preguntas del agente",
      shortcuts: [
        { label: "Elegir una respuesta", keys: ["1–9"] },
        { label: "Elegir una respuesta mientras escribes", keys: ["Alt", "1–9"] },
      ],
    },
  ]
}
