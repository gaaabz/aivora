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
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
}

const FILES: ReadonlyMap<string, string> = new Map([
  ["/", "index.html"],
  ["/manifest.webmanifest", "manifest.webmanifest"],
  ["/sw.js", "sw.js"],
  ["/icon-192.png", "icon-192.png"],
  ["/icon-512.png", "icon-512.png"],
  ["/icon-maskable-512.png", "icon-maskable-512.png"],
  ["/apple-touch-icon.png", "apple-touch-icon.png"],
])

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
      "cache-control": FILES.has(path) ? "no-cache" : "public, max-age=31536000, immutable",
      "content-length": body.length,
      "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
    })
    response.end(body)
  }

  #find(path: string): string | undefined {
    if (this.#dir === undefined) return undefined
    const known = FILES.get(path)
    if (known !== undefined) return join(this.#dir, known)
    const folder = join(this.#dir, "assets")
    const name = path.slice(ASSETS_PATH.length)
    this.#assets ??= new Set(readdirSync(folder))
    return this.#assets.has(name) ? join(folder, name) : undefined
  }
}
