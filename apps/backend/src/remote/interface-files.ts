import { readdirSync } from "node:fs"
import { readFile } from "node:fs/promises"
import type { ServerResponse } from "node:http"
import { extname, join } from "node:path"
import { ASSETS_PATH } from "./route-access.ts"

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
}

export const INTERFACE_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ")

export class InterfaceFiles {
  readonly #dir: string | undefined
  #assets: ReadonlySet<string> | undefined

  constructor(dir: string | undefined) {
    this.#dir = dir
  }

  async send(path: string, response: ServerResponse): Promise<void> {
    const file = this.#find(path)
    const body = file === undefined ? undefined : await readFile(file).catch(() => undefined)
    const headers = {
      "content-security-policy": INTERFACE_POLICY,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    }
    if (file === undefined || body === undefined) {
      response.writeHead(404, {
        ...headers,
        "cache-control": "no-store",
        "content-type": "text/plain; charset=utf-8",
      })
      response.end("Esta versión de Aivora no tiene este archivo.")
      return
    }
    response.writeHead(200, {
      ...headers,
      "cache-control": path === "/" ? "no-cache" : "public, max-age=31536000, immutable",
      "content-length": body.length,
      "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
    })
    response.end(body)
  }

  #find(path: string): string | undefined {
    if (this.#dir === undefined) return undefined
    if (path === "/") return join(this.#dir, "index.html")
    const folder = join(this.#dir, "assets")
    const name = path.slice(ASSETS_PATH.length)
    this.#assets ??= new Set(readdirSync(folder))
    return this.#assets.has(name) ? join(folder, name) : undefined
  }
}
