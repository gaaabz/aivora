import { readFileSync } from "node:fs"
import { createContext, runInContext } from "node:vm"
import { describe, expect, it, vi } from "vitest"

const SOURCE = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8")
const ORIGIN = "https://pc.example.ts.net:8444"

function worker(answer: () => Promise<Response>) {
  const listeners = new Map<string, (event: unknown) => void>()
  const network = vi.fn(answer)
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn() },
  }
  runInContext(SOURCE, createContext({ self, fetch: network, Response, URL, AbortSignal, crypto }))
  return {
    network,
    async open(path: string, mode = "navigate"): Promise<Response | undefined> {
      let response: Promise<Response> | undefined
      listeners.get("fetch")?.({
        request: { url: `${ORIGIN}${path}`, mode },
        respondWith: (value: Promise<Response>) => {
          response = value
        },
      })
      return response
    },
  }
}

describe("the service worker", () => {
  it("leaves everything but the opening of a page to the browser", async () => {
    const { open, network } = worker(async () => new Response("ok"))
    for (const [path, mode] of [
      ["/media?ticket=abc", "no-cors"],
      ["/media?ticket=abc", "navigate"],
      ["/media/ticket", "cors"],
      ["/session/events", "cors"],
      ["/session/prompt", "cors"],
      ["/remote/session", "cors"],
      ["/clients", "cors"],
      ["/assets/index-1.js", "cors"],
      ["/", "cors"],
    ] as const) {
      expect(await open(path, mode), `${mode} ${path}`).toBeUndefined()
    }
    expect(network).not.toHaveBeenCalled()
  })

  it("stores nothing", () => {
    expect(SOURCE).not.toMatch(/caches|indexedDB|localStorage|authorization/i)
  })

  it("gives the page of the computer as it came", async () => {
    const page = new Response("<!doctype html>")
    const { open } = worker(async () => page)
    expect(await open("/")).toBe(page)
    const refused = new Response("", { status: 404 })
    expect(await worker(async () => refused).open("/vincular")).toBe(refused)
  })

  it.each([
    ["does not answer", () => Promise.reject(new TypeError("offline"))],
    ["is off behind Tailscale", async () => new Response("", { status: 502 })],
  ])("says that the PC does not answer when it %s", async (_case, answer) => {
    const page = await worker(answer).open("/")
    expect(page?.status).toBe(503)
    expect(page?.headers.get("cache-control")).toBe("no-store")
    const policy = page?.headers.get("content-security-policy") ?? ""
    expect(policy).toContain("default-src 'none'")
    expect(policy).not.toContain("unsafe")
    const html = (await page?.text()) ?? ""
    expect(html).toContain("Tu PC no responde")
    expect(html).toContain(">Reintentar</button>")
    const [, nonce] = /script-src 'nonce-([^']+)'/.exec(policy) ?? []
    expect(html).toContain(`<script type="module" nonce="${nonce}">`)
  })
})
