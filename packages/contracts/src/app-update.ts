export const RELEASES_URL = "https://github.com/gaaabz/aivora/releases"

export const APP_UPDATE_ACTIONS = ["check", "download", "install"] as const

export type AppUpdateAction = (typeof APP_UPDATE_ACTIONS)[number]

export type AppUpdateStatus =
  | "disabled"
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "downloaded"
  | "error"

export interface AppUpdateNotes {
  readonly items: readonly string[]
  readonly totalItems: number
}

export interface AppUpdateState {
  readonly status: AppUpdateStatus
  readonly currentVersion: string
  readonly version: string | null
  readonly releasedAt: string | null
  readonly notes: AppUpdateNotes
  readonly downloadPercent: number | null
  readonly message: string | null
  readonly opensDownloadPage: boolean
}

export interface AppUpdateBridge {
  appUpdate(): Promise<AppUpdateState>
  changeAppUpdate(action: AppUpdateAction): Promise<AppUpdateState>
  onAppUpdate(handler: (state: AppUpdateState) => void): () => void
}

export function isAppUpdateAction(value: unknown): value is AppUpdateAction {
  return APP_UPDATE_ACTIONS.some((action) => action === value)
}
