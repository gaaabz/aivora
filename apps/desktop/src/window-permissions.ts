import type { Session } from "electron"
import { originOf } from "./installed-app.ts"

const OWN_PERMISSIONS: ReadonlySet<string> = new Set([
  "notifications",
  "clipboard-sanitized-write",
  "fullscreen",
])

function sameOrigin(url: string | undefined, origin: string): boolean {
  try {
    return url !== undefined && originOf(url) === origin
  } catch {
    return false
  }
}

export function windowMay(
  origin: string,
  permission: string,
  url: string | undefined,
  media: readonly string[] = [],
): boolean {
  if (!sameOrigin(url, origin)) return false
  if (permission === "media") return media.length > 0 && media.every((type) => type === "audio")
  return OWN_PERMISSIONS.has(permission)
}

export function guardWindowPermissions(
  session: Pick<Session, "setPermissionCheckHandler" | "setPermissionRequestHandler">,
  origin: string,
  askSystemForMicrophone?: () => Promise<boolean>,
): void {
  session.setPermissionRequestHandler((_contents, permission, callback, details) => {
    const media = "mediaTypes" in details ? details.mediaTypes : undefined
    const allowed = windowMay(origin, permission, details.requestingUrl, media)
    if (!allowed || permission !== "media" || askSystemForMicrophone === undefined) {
      callback(allowed)
      return
    }
    void askSystemForMicrophone().then(callback, () => callback(false))
  })
  session.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) =>
    windowMay(
      origin,
      permission,
      requestingOrigin,
      details.mediaType === undefined ? [] : [details.mediaType],
    ),
  )
}
