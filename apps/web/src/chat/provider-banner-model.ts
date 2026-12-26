import type { ProviderStatus } from "@aivora/contracts"

export type BannerTone = "error" | "warning"

export interface ProviderBanner {
  readonly key: string
  readonly providerId: ProviderStatus["id"]
  readonly tone: BannerTone
  readonly role: "alert" | "status"
  readonly title: string
  readonly text: string
  readonly dismissLabel: string
}

export function shouldShowProviderBanner(status: ProviderStatus): boolean {
  const compatibility = status.compatibility?.status
  if (compatibility === "broken") return true
  if (compatibility === "unsupported" && status.status === "ready") return true
  return status.status !== "ready" && status.status !== "disabled"
}

function titleOf(status: ProviderStatus): string {
  const name = status.displayName
  const version = status.version ?? "desconocida"
  if (status.status === "error" && status.auth === "unauthenticated") {
    return `${name} no tiene sesión iniciada`
  }
  if (status.compatibility?.status === "unsupported") {
    return `La versión ${version} de ${name} no está soportada`
  }
  if (status.compatibility?.status === "broken") {
    return `La versión ${version} de ${name} es conocida por fallar`
  }
  return `Estado del proveedor ${name}`
}

function textOf(status: ProviderStatus): string {
  const message = status.message ?? status.compatibility?.message
  if (message !== undefined && message.trim() !== "") return message
  if (status.auth === "unauthenticated")
    return "Inicia sesión desde la CLI para autenticarte de nuevo."
  if (status.status === "error") return `${status.displayName} no está disponible.`
  return `${status.displayName} tiene disponibilidad limitada.`
}

export function providerBannerOf(status: ProviderStatus | null): ProviderBanner | null {
  if (status === null || !shouldShowProviderBanner(status)) return null
  const tone: BannerTone =
    status.status === "warning" || status.compatibility?.status === "unsupported"
      ? "warning"
      : "error"
  const text = textOf(status)
  return {
    key: `${status.id}|${status.status}|${text}`,
    providerId: status.id,
    tone,
    role: tone === "error" ? "alert" : "status",
    title: titleOf(status),
    text,
    dismissLabel: `Descartar ${tone === "error" ? "error" : "aviso"} de ${status.displayName}`,
  }
}

const dismissedBanners = new Set<string>()

export function isBannerDismissed(
  key: string,
  dismissed: ReadonlySet<string> = dismissedBanners,
): boolean {
  return dismissed.has(key)
}

export function dismissBanner(key: string, dismissed: Set<string> = dismissedBanners): void {
  dismissed.add(key)
}
