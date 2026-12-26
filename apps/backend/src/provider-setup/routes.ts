import { type ProviderSetupCommand, parseProviderSetupCommand } from "@aivora/contracts"
import type { AuditLog } from "../audit-log.ts"
import type { RouteAnswer } from "../harness-routes.ts"
import { PROVIDER_HOSTS } from "./provider-release.ts"
import type { ProviderSetupService } from "./provider-setup.ts"

export const PROVIDER_SETUP_PATH = "/providers/setup"
export const MAX_PROVIDER_SETUP_REQUEST_BYTES = 8 * 1024

export interface ProviderSetupSurface {
  readonly service: ProviderSetupService
  readonly audit: AuditLog
}

export function answerProviderSetup({ service }: ProviderSetupSurface): RouteAnswer {
  return { status: 200, body: JSON.stringify({ providers: service.status() }) }
}

export function answerProviderSetupChange(
  surface: ProviderSetupSurface,
  rawBody: string,
): RouteAnswer {
  const { service, audit } = surface
  let command: ProviderSetupCommand | undefined
  try {
    command = parseProviderSetupCommand(JSON.parse(rawBody))
  } catch {}
  if (command === undefined) {
    return {
      status: 400,
      body: JSON.stringify({
        error: "malformed_request",
        message: "Esta acción del proveedor no existe.",
      }),
    }
  }
  const { action, driver } = command
  if (service.change(command) && (action === "install" || action === "update")) {
    audit.append({
      event: "capability.consent",
      id: `provider-${driver}`,
      version: service.status().find((setup) => setup.driver === driver)?.latest ?? "latest",
      permissions: { "net.hosts": [...PROVIDER_HOSTS[driver]], "process.spawn": true },
      actor: "user",
    })
  }
  return answerProviderSetup(surface)
}
