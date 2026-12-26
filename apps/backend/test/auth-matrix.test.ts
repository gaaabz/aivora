import { request as httpRequest } from "node:http"
import { afterEach, describe, expect, it } from "vitest"
import { type BackendServer, HEALTHZ_PATH, startServer } from "../src/server.ts"

/**
 * The auth matrix is exercised against a real server listening on an ephemeral
 * loopback port, through the public HTTP surface only. No internal helper is called.
 */

const TOKEN = "launch-token-for-tests-9db1f4c2"
const ORIGIN = "http://127.0.0.1:5173"

const running: BackendServer[] = []

async function launch(): Promise<{ baseUrl: string; port: number }> {
  const server = await startServer({ token: TOKEN, allowedOrigins: [ORIGIN] })
  running.push(server)
  return { baseUrl: `http://127.0.0.1:${server.port}`, port: server.port }
}

interface Observed {
  readonly status: number
  readonly body: string
  readonly headers: Record<string, string | string[] | undefined>
}

function call(
  port: number,
  path: string,
  method: string,
  headers: Record<string, string>,
): Promise<Observed> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      let body = ""
      res.setEncoding("utf8")
      res.on("data", (chunk: string) => {
        body += chunk
      })
      res.on("end", () => {
        resolve({ status: res.statusCode ?? 0, body, headers: res.headers })
      })
    })
    req.on("error", reject)
    req.end()
  })
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((server) => server.close()))
})

describe("GET /healthz", () => {
  it("answers 200 pong with the matching bearer and an allowlisted Origin", async () => {
    const { port } = await launch()

    const observed = await call(port, HEALTHZ_PATH, "GET", {
      authorization: `Bearer ${TOKEN}`,
      origin: ORIGIN,
    })

    expect(observed.status).toBe(200)
    expect(observed.body).toBe("pong")
    expect(observed.headers["content-type"]).toBe("text/plain; charset=utf-8")
    expect(observed.headers["access-control-allow-origin"]).toBe(ORIGIN)
  })

  it("answers 401 without a bearer", async () => {
    const { port } = await launch()

    const observed = await call(port, HEALTHZ_PATH, "GET", { origin: ORIGIN })

    expect(observed.status).toBe(401)
    expect(observed.body).not.toBe("pong")
  })

  it("answers 401 with a wrong bearer", async () => {
    const { port } = await launch()

    const observed = await call(port, HEALTHZ_PATH, "GET", {
      authorization: "Bearer not-the-launch-token",
      origin: ORIGIN,
    })

    expect(observed.status).toBe(401)
    expect(observed.body).not.toBe("pong")
  })

  it("answers 401 when the Origin header is missing", async () => {
    const { port } = await launch()

    const observed = await call(port, HEALTHZ_PATH, "GET", {
      authorization: `Bearer ${TOKEN}`,
    })

    expect(observed.status).toBe(401)
    expect(observed.body).not.toBe("pong")
  })

  it("answers 401 when the Origin is not in the allowlist", async () => {
    const { port } = await launch()

    const observed = await call(port, HEALTHZ_PATH, "GET", {
      authorization: `Bearer ${TOKEN}`,
      origin: "http://evil.example",
    })

    expect(observed.status).toBe(401)
    expect(observed.body).not.toBe("pong")
    expect(observed.headers["access-control-allow-origin"]).toBeUndefined()
  })
})

describe("the loopback surface accepts no other route", () => {
  it("answers 404 for an unknown path even with valid credentials", async () => {
    const { port } = await launch()

    const observed = await call(port, "/admin/secrets", "GET", {
      authorization: `Bearer ${TOKEN}`,
      origin: ORIGIN,
    })

    expect(observed.status).toBe(404)
    expect(observed.body).not.toBe("pong")
  })

  it("answers 204 to the CORS preflight of an allowlisted Origin", async () => {
    const { port } = await launch()

    const observed = await call(port, HEALTHZ_PATH, "OPTIONS", {
      origin: ORIGIN,
      "access-control-request-method": "GET",
      "access-control-request-headers": "authorization",
    })

    expect(observed.status).toBe(204)
    expect(observed.headers["access-control-allow-origin"]).toBe(ORIGIN)
    expect(observed.headers["access-control-allow-headers"]).toEqual(
      expect.stringContaining("authorization"),
    )
    expect(observed.body).toBe("")
  })

  it("answers 401 to a preflight from a foreign Origin", async () => {
    const { port } = await launch()

    const observed = await call(port, HEALTHZ_PATH, "OPTIONS", {
      origin: "http://evil.example",
      "access-control-request-method": "GET",
    })

    expect(observed.status).toBe(401)
    expect(observed.headers["access-control-allow-origin"]).toBeUndefined()
  })
})

describe("the loopback surface accepts no other method", () => {
  it("answers 405 to a non-GET method on healthz, even with valid credentials", async () => {
    const { port } = await launch()

    const observed = await call(port, HEALTHZ_PATH, "POST", {
      authorization: `Bearer ${TOKEN}`,
      origin: ORIGIN,
      "content-type": "text/plain",
    })

    expect(observed.status).toBe(405)
    expect(observed.body).toBe("method not allowed")
    expect(observed.body).not.toBe("pong")
    expect(observed.headers.allow).toBe("GET, OPTIONS")
  })

  it("answers 405 to a non-GET method without credentials instead of pretending 401", async () => {
    const { port } = await launch()

    const observed = await call(port, HEALTHZ_PATH, "DELETE", {})

    expect(observed.status).toBe(405)
    expect(observed.body).toBe("method not allowed")
    expect(observed.headers.allow).toBe("GET, OPTIONS")
  })
})
