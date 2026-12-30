export type SettingsPaneId =
  | "general"
  | "appearance"
  | "notif"
  | "keys"
  | "voice"
  | "devices"
  | "archived"
  | "providers"
  | "memory"
  | "skills"
  | "routines"
  | "clients"
  | "vault"
  | "video"
  | "apps"

export interface SettingsNavItem {
  readonly id: SettingsPaneId
  readonly label: string
}

export interface SettingsNavGroup {
  readonly label: string
  readonly items: readonly SettingsNavItem[]
}

export const SETTINGS_NAV: readonly SettingsNavGroup[] = [
  {
    label: "Aplicación",
    items: [
      { id: "general", label: "General" },
      { id: "appearance", label: "Apariencia" },
      { id: "notif", label: "Notificaciones" },
      { id: "keys", label: "Teclado" },
      { id: "voice", label: "Voz" },
      { id: "devices", label: "Dispositivos" },
    ],
  },
  {
    label: "Agentes",
    items: [
      { id: "providers", label: "Proveedores" },
      { id: "memory", label: "Memoria" },
      { id: "skills", label: "Habilidades" },
      { id: "routines", label: "Rutinas" },
    ],
  },
  {
    label: "Espacio",
    items: [
      { id: "clients", label: "Clientes" },
      { id: "apps", label: "Integraciones" },
      { id: "archived", label: "Archivadas" },
      { id: "vault", label: "Claves" },
      { id: "video", label: "Vídeo e imágenes" },
    ],
  },
]

export const CLIENT_SECTIONS = [
  { id: "general", label: "General" },
  { id: "brand", label: "Marca" },
  { id: "accounts", label: "Cuentas" },
  { id: "memory", label: "Memoria" },
  { id: "browser", label: "Navegador" },
] as const

export type ClientSectionId = (typeof CLIENT_SECTIONS)[number]["id"]

export interface ClientTarget {
  readonly clientId: string
  readonly section: ClientSectionId
}

export const DEFAULT_SETTINGS_PANE: SettingsPaneId = "general"

export function settingsPaneTitle(id: SettingsPaneId): string {
  for (const group of SETTINGS_NAV) {
    const item = group.items.find((entry) => entry.id === id)
    if (item) return item.label
  }
  return id
}

export function filterSettingsNav(query: string): readonly SettingsNavGroup[] {
  const needle = query.trim().toLocaleLowerCase("es")
  if (needle === "") return SETTINGS_NAV
  return SETTINGS_NAV.flatMap((group) => {
    const items = group.items.filter((item) => item.label.toLocaleLowerCase("es").includes(needle))
    return items.length > 0 ? [{ label: group.label, items }] : []
  })
}
