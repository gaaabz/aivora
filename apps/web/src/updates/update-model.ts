import type { AppUpdateAction, AppUpdateBridge, AppUpdateState } from "@aivora/contracts"

export function readUpdateBridge(candidate: unknown): AppUpdateBridge | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined
  return typeof (candidate as Partial<AppUpdateBridge>).appUpdate === "function"
    ? (candidate as AppUpdateBridge)
    : undefined
}

export function offersUpdate({ status }: AppUpdateState): boolean {
  return status === "available" || status === "downloading" || status === "downloaded"
}

export function showsUpdateButton(state: AppUpdateState): boolean {
  return offersUpdate(state) || state.status === "checking" || state.status === "error"
}

export function nextUpdateAction({ status }: AppUpdateState): AppUpdateAction | null {
  if (status === "available") return "download"
  if (status === "downloaded") return "install"
  if (status === "disabled" || status === "checking" || status === "downloading") return null
  return "check"
}

export function updateTooltip(state: AppUpdateState): string {
  const { status, version, downloadPercent, message, opensDownloadPage } = state
  if (status === "available") {
    if (opensDownloadPage) {
      return `Versión ${version} disponible. Pulsa para abrir la página de descarga.`
    }
    return message === null
      ? `Actualización ${version} lista para descargar`
      : `La descarga de ${version} falló. Pulsa para reintentar.`
  }
  if (status === "downloading") {
    return `Descargando la actualización (${Math.floor(downloadPercent ?? 0)}%)`
  }
  if (status === "downloaded") {
    return `Actualización ${version} descargada. Pulsa para reiniciar e instalar.`
  }
  if (status === "checking") return "Buscando actualizaciones…"
  if (status === "up-to-date") return "Al día"
  return "Buscar actualizaciones"
}

export function updateLabel(state: AppUpdateState): string {
  if (state.message === null) return updateTooltip(state)
  return `${updateTooltip(state)}${state.status === "error" ? ":" : ""} ${state.message}`
}

export function updateCardTitle(state: AppUpdateState): string {
  if (state.status === "available" && state.message === null) {
    return state.opensDownloadPage
      ? "Versión nueva disponible"
      : "Actualización lista para descargar"
  }
  return state.status === "downloaded" ? "Actualización lista para instalar" : updateTooltip(state)
}

export function updateButtonLabel({ status, opensDownloadPage }: AppUpdateState): string {
  if (status === "available") return opensDownloadPage ? "Abrir la descarga" : "Descargar"
  if (status === "downloaded") return "Instalar"
  if (status === "checking") return "Buscando…"
  if (status === "downloading") return "Descargando…"
  return status === "up-to-date" ? "Al día" : "Buscar actualizaciones"
}

export function versionDescription(state: AppUpdateState): string {
  if (state.status === "available" || state.status === "downloaded") {
    return "Actualización disponible."
  }
  return state.status === "disabled" && state.message !== null
    ? state.message
    : "Versión actual de la aplicación."
}
