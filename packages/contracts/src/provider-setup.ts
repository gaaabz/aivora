import {
  isProviderInstanceId,
  type ProviderInstanceId,
  type ProviderSettingsProviderId,
} from "./provider-settings.ts"

export type ProviderSetupTask = "install" | "update" | "sign-in"

export type ProviderSetupState = "unsupported" | "missing" | "installed"

export interface ProviderSetup {
  readonly driver: ProviderSettingsProviderId
  readonly state: ProviderSetupState
  readonly device: string
  readonly source: string
  readonly checking: boolean
  readonly canUpdate: boolean
  readonly origin?: "managed" | "own"
  readonly version?: string
  readonly latest?: string
  readonly downloadBytes?: number
  readonly checkedAt?: string
  readonly updateCommand?: string
  readonly task?: ProviderSetupTask
  readonly instanceId?: ProviderInstanceId
  readonly percent?: number
  readonly signInUrl?: string
  readonly error?: string
}

export const PROVIDER_CODE_MAX_LENGTH = 4096

const PLAIN_ACTIONS = ["install", "cancel", "check", "update"] as const

export type ProviderSetupCommand =
  | {
      readonly action: (typeof PLAIN_ACTIONS)[number]
      readonly driver: ProviderSettingsProviderId
    }
  | {
      readonly action: "sign-in"
      readonly driver: ProviderSettingsProviderId
      readonly instanceId: ProviderInstanceId
    }
  | {
      readonly action: "code"
      readonly driver: ProviderSettingsProviderId
      readonly code: string
    }

export type ProviderSetupOutcome =
  | { readonly ok: true; readonly providers: readonly ProviderSetup[] }
  | { readonly ok: false; readonly message: string }

export interface ProviderSetupBridge {
  providerSetup(): Promise<ProviderSetupOutcome>
  changeProviderSetup(command: ProviderSetupCommand): Promise<ProviderSetupOutcome>
}

export function parseProviderSetupCommand(value: unknown): ProviderSetupCommand | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const { action, driver, instanceId, code } = value as Record<string, unknown>
  if (driver !== "claude" && driver !== "codex") return undefined
  const plain = PLAIN_ACTIONS.find((known) => known === action)
  if (plain !== undefined) return { action: plain, driver }
  if (action === "sign-in" && isProviderInstanceId(instanceId)) {
    return { action, driver, instanceId }
  }
  if (action === "code" && typeof code === "string") {
    const text = code.trim()
    if (/^\S+$/.test(text) && text.length <= PROVIDER_CODE_MAX_LENGTH) {
      return { action, driver, code: text }
    }
  }
  return undefined
}
