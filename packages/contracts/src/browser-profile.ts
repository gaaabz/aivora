import { isClientId } from "./client.ts"

export const META_ORIGINS: readonly string[] = [
  "https://business.facebook.com",
  "https://www.facebook.com",
  "https://www.instagram.com",
  "https://auth.meta.com",
]

export const META_START_URL = "https://business.facebook.com/"

export const TIKTOK_ORIGINS: readonly string[] = ["https://www.tiktok.com"]

export const TIKTOK_START_URL = "https://www.tiktok.com/"

export const CHAT_BROWSER_TOOLS = {
  open: "browser_open",
  look: "browser_look",
  click: "browser_click",
  scroll: "browser_scroll",
  back: "browser_back",
  save: "browser_save_posts",
} as const

const OPERATIONS = [
  "status",
  "enable_meta",
  "disable_meta",
  "enable_tiktok",
  "disable_tiktok",
  "close_session",
  "delete",
] as const

export type BrowserProfileOperation = (typeof OPERATIONS)[number]

export interface BrowserProfileCommand {
  readonly operation: BrowserProfileOperation
  readonly clientId: string
}

export interface BrowserProfileStatus {
  readonly metaEnabled: boolean
  readonly tiktokEnabled: boolean
  readonly restartNeeded: boolean
}

export type BrowserProfileOutcome =
  | { readonly ok: true; readonly profile: BrowserProfileStatus }
  | { readonly ok: false; readonly message: string }

export function parseBrowserProfileCommand(input: unknown): BrowserProfileCommand | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const { operation, clientId } = input as Record<string, unknown>
  const known = OPERATIONS.find((candidate) => candidate === operation)
  return known !== undefined && isClientId(clientId) ? { operation: known, clientId } : undefined
}
