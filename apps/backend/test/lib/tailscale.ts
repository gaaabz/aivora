import type { RunTailscale } from "../../src/remote/tailscale.ts"

interface Site {
  readonly Handlers: Record<string, { readonly Proxy: string }>
}

export interface FakeTailscale {
  readonly run: RunTailscale
  readonly calls: string[]
  readonly web: Record<string, Site>
  state: string
  installed: boolean
  https: boolean
  serveWorks: boolean
}

export const FAKE_HOST = "pc.example.ts.net"

export function fakeTailscale(): FakeTailscale {
  const calls: string[] = []
  const web: Record<string, Site> = {}
  const done = (stdout = "", code = 0) => ({ kind: "done", code, stdout }) as const
  const fake: FakeTailscale = {
    calls,
    web,
    state: "Running",
    installed: true,
    https: true,
    serveWorks: true,
    run: async (args) => {
      calls.push(args.join(" "))
      if (!fake.installed) return { kind: "missing" }
      if (args[0] === "status") {
        return done(
          JSON.stringify({
            BackendState: fake.state,
            Self: { DNSName: `${FAKE_HOST}.`, CapMap: fake.https ? { https: null } : {} },
          }),
        )
      }
      if (args[1] === "status") {
        const ports = Object.keys(web).map((site) => site.split(":")[1] ?? "")
        return done(
          ports.length === 0
            ? "null"
            : JSON.stringify({
                TCP: Object.fromEntries(ports.map((port) => [port, { HTTPS: true }])),
                Web: web,
              }),
        )
      }
      const port = args.find((arg) => arg.startsWith("--https="))?.slice("--https=".length)
      const site = `${FAKE_HOST}:${port}`
      if (args.at(-1) === "off") {
        if (web[site]?.Handlers["/"] === undefined) return done("", 1)
        delete web[site].Handlers["/"]
        if (Object.keys(web[site].Handlers).length === 0) delete web[site]
        return done()
      }
      if (fake.serveWorks) {
        web[site] = { Handlers: { ...web[site]?.Handlers, "/": { Proxy: String(args.at(-1)) } } }
      }
      return done()
    },
  }
  return fake
}

export function publishedPort(fake: FakeTailscale, servePort = 8444): number {
  const proxy = fake.web[`${FAKE_HOST}:${servePort}`]?.Handlers["/"]?.Proxy
  if (proxy === undefined) throw new Error("nothing is published")
  return Number(new URL(proxy).port)
}
