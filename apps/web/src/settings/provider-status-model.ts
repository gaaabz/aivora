import type {
  ProviderCustomModel,
  ProviderSettingsProviderId,
  ProviderStatus,
} from "@aivora/contracts"

export interface ProviderInfo {
  readonly id: ProviderSettingsProviderId
  readonly name: string
  readonly bin: string
  readonly homeVariable: string
}

const PROVIDER_INFO_BY_ID: Readonly<Record<ProviderSettingsProviderId, ProviderInfo>> = {
  codex: { id: "codex", name: "Codex", bin: "codex", homeVariable: "CODEX_HOME" },
  claude: { id: "claude", name: "Claude Code", bin: "claude", homeVariable: "CLAUDE_CONFIG_DIR" },
}

export const PROVIDER_INFOS: readonly ProviderInfo[] = [
  PROVIDER_INFO_BY_ID.codex,
  PROVIDER_INFO_BY_ID.claude,
]

export function providerInfo(id: ProviderSettingsProviderId): ProviderInfo {
  return PROVIDER_INFO_BY_ID[id]
}

export const DEFAULT_PROVIDER_ID: ProviderSettingsProviderId = "codex"

export type StatusTone = "ready" | "warning" | "error" | "disabled" | "neutral"

export interface StatusSummary {
  readonly title: string
  readonly detail?: string
}

export function providerSummary(
  status: ProviderStatus | undefined,
  enabled: boolean,
): StatusSummary {
  if (status === undefined) {
    return {
      title: "Comprobando el estado del proveedor",
      detail: "Esperando a que el servidor informe de la instalación y la autenticación.",
    }
  }
  if (!enabled || status.status === "disabled") return { title: "Desactivado" }
  if (!status.installed) {
    return { title: "No encontrado", detail: status.message ?? "CLI no detectada en el PATH." }
  }
  if (status.auth === "unauthenticated") return { title: "No autenticado" }
  if (status.status === "warning") {
    return {
      title: "Requiere atención",
      detail:
        status.message ??
        "El proveedor está instalado, pero el servidor no pudo verificarlo del todo.",
    }
  }
  if (status.status === "error") {
    return {
      title: "No disponible",
      detail: status.message ?? "El proveedor falló en las comprobaciones de arranque.",
    }
  }
  if (status.auth === "authenticated") return { title: "Autenticado" }
  return { title: "Disponible" }
}

export function statusTone(status: ProviderStatus | undefined, enabled: boolean): StatusTone {
  if (status === undefined) return "neutral"
  if (!enabled || status.status === "disabled") return "disabled"
  return status.status
}

const MINUTE_MS = 60_000

export function timeAgo(at: string | undefined, now: number): string | undefined {
  if (at === undefined) return undefined
  const then = Date.parse(at)
  if (Number.isNaN(then)) return undefined
  const minutes = Math.floor(Math.max(0, now - then) / MINUTE_MS)
  if (minutes < 1) return "hace menos de 1 min"
  if (minutes < 60) return `hace ${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `hace ${hours} h`
  return `hace ${Math.floor(hours / 24)} d`
}

export function verifiedAgo(checkedAt: string | undefined, now: number): string | undefined {
  const ago = timeAgo(checkedAt, now)
  return ago === undefined ? undefined : `Verificado ${ago}`
}

export interface ModelRow {
  readonly slug: string
  readonly name: string
  readonly custom: boolean
}

export function modelRows(
  status: ProviderStatus | undefined,
  customModels: readonly ProviderCustomModel[],
): readonly ModelRow[] {
  const custom = new Set(customModels.map((model) => model.slug))
  const builtIn = (status?.models ?? [])
    .filter((model) => !custom.has(model.slug))
    .map((model) => ({ slug: model.slug, name: model.name, custom: false }))
  const own = customModels.map((model) => ({
    slug: model.slug,
    name: model.name === "" ? model.slug : model.name,
    custom: true,
  }))
  return [...builtIn, ...own]
}

export function filterModels(rows: readonly ModelRow[], query: string): readonly ModelRow[] {
  const needle = query.trim().toLowerCase()
  return rows.filter(
    (row) => row.name.toLowerCase().includes(needle) || row.slug.toLowerCase().includes(needle),
  )
}

export function modelCountLabel(count: number): string {
  return `${count} ${count === 1 ? "modelo" : "modelos"}`
}
