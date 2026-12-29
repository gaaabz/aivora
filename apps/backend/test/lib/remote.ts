import { mkdtempSync } from "node:fs"
import { request as httpRequest, type IncomingHttpHeaders } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { REMOTE_PAIR_PATH, type RemotePairing, type RemotePermission } from "@aivora/contracts"
import { ClientsStore } from "../../src/clients/clients-store.ts"
import { RemoteAccess } from "../../src/remote/remote-access.ts"
import { createTailscale } from "../../src/remote/tailscale.ts"
import { type BackendServerOptions, startServer } from "../../src/server.ts"
import { removeData } from "./database.ts"
import { FAKE_HOST, fakeTailscale, publishedPort } from "./tailscale.ts"

export const ADDRESS = `https://${FAKE_HOST}:8444`

export interface Answer {
  readonly status: number
  readonly headers: IncomingHttpHeaders
  readonly body: Buffer
}

export interface RemoteAivora {
  readonly dir: string
  readonly clock: { now: number }
  readonly remote: RemoteAccess
  readonly port: number
  readonly windowPort: number
  pair(permission?: RemotePermission, clients?: readonly string[]): Promise<RemotePairing>
  call(
    method: string,
    path: string,
    options?: { readonly headers?: Record<string, string>; readonly body?: unknown },
  ): Promise<Answer>
  close(): Promise<void>
}

export async function launchRemote(
  options: {
    readonly orchestrator?: NonNullable<BackendServerOptions["orchestrator"]>
    readonly interfaceDir?: string
    readonly answerWithinMs?: number
    readonly surfaces?: (dir: string, clients: ClientsStore) => Partial<BackendServerOptions>
  } = {},
): Promise<RemoteAivora> {
  const dir = mkdtempSync(join(tmpdir(), "aivora-remote-"))
  const clock = { now: Date.now() }
  const tailscale = fakeTailscale()
  const clients = new ClientsStore({ dir })
  const remote = new RemoteAccess({
    dir,
    interfaceDir: options.interfaceDir,
    clients,
    tailscale: createTailscale(tailscale.run),
    now: () => clock.now,
  })
  const server = await startServer({
    token: "launch-token-for-tests",
    allowedOrigins: ["http://127.0.0.1:5173"],
    clients,
    remote,
    ...options.surfaces?.(dir, clients),
    ...(options.answerWithinMs === undefined ? {} : { answerWithinMs: options.answerWithinMs }),
    ...(options.orchestrator === undefined ? {} : { orchestrator: options.orchestrator }),
  })
  const enabled = await remote.run({ action: "enable" })
  if (!enabled.ok) throw new Error(enabled.message)
  const port = publishedPort(tailscale)

  const call: RemoteAivora["call"] = (method, path, { headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const request = httpRequest(
        { host: "127.0.0.1", port, method, path, headers },
        (response) => {
          const chunks: Buffer[] = []
          response.on("data", (chunk: Buffer) => chunks.push(chunk))
          response.on("error", reject)
          response.on("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body: Buffer.concat(chunks),
            }),
          )
        },
      )
      request.on("error", reject)
      request.end(body === undefined ? undefined : JSON.stringify(body))
    })

  return {
    dir,
    clock,
    remote,
    port,
    windowPort: server.port,
    call,
    async pair(permission = "device", chosen = []) {
      const outcome = await remote.run({
        action: "create_code",
        name: "Prueba",
        permission,
        clients: chosen,
      })
      if (!outcome.ok || outcome.code === undefined) throw new Error("no code")
      const answer = await call("POST", REMOTE_PAIR_PATH, { body: { code: outcome.code.code } })
      return JSON.parse(String(answer.body)) as RemotePairing
    },
    async close() {
      await remote.close()
      await server.close()
      removeData(dir)
    },
  }
}
