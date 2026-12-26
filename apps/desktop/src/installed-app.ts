import { isAbsolute, relative, resolve } from "node:path"

export const APP_NAME = "Aivora"
export const APP_ID = "com.aivora.app"
export const APP_SCHEME = "aivora"
const APP_HOST = "app"
export const APP_URL = `${APP_SCHEME}://${APP_HOST}/`

export function originOf(url: string): string {
  const { protocol, host } = new URL(url)
  return `${protocol}//${host}`
}

export function interfaceFile(root: string, requested: string): string | undefined {
  try {
    const { host, pathname } = new URL(requested)
    if (host !== APP_HOST) return undefined
    const file = resolve(
      root,
      `.${pathname === "/" ? "/index.html" : decodeURIComponent(pathname)}`,
    )
    const inside = relative(root, file)
    return inside === "" || inside.startsWith("..") || isAbsolute(inside) ? undefined : file
  } catch {
    return undefined
  }
}

export function withoutDevelopmentVariables(env: Record<string, string | undefined>): void {
  for (const name of Object.keys(env)) {
    if (name.toUpperCase().startsWith("AIVORA_")) delete env[name]
  }
}
