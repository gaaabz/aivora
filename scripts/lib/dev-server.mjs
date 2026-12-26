/**
 * Single source of truth for the dev server coordinates.
 *
 * The port is fixed and `strictPort` is on, because the renderer origin is the backend's
 * whole `Origin` allowlist for the session: main turns this URL into `AIVORA_RENDERER_URL`,
 * and `apps/desktop/src/main.ts` hands its origin to the backend as the one origin it accepts.
 * `apps/web/vite.config.ts` declares the same defaults for a bare `vite` run.
 *
 * `AIVORA_DEV_PORT` moves the port, and it moves it in every place the port is derived — this
 * module is the only source of the coordinates, so the dev stack, the URL main is handed and the
 * backend's allowlist all move together. Unset (or empty) keeps 5173, so nothing else changes.
 *
 * The reason it exists, recorded rather than rediscovered: the port used to be a frozen constant,
 * so an app running under `pnpm dev` and a `pnpm check:acceptance` could not coexist — the
 * acceptance run starts its own renderer on the same fixed port, and `strictPort` makes that a
 * failure ("Port 5173 is already in use") instead of a second server.
 */

export const DEV_PORT_ENV = "AIVORA_DEV_PORT"

/** The port every run uses when nothing overrides it. */
export const DEFAULT_DEV_PORT = 5173

const DEV_HOST = "127.0.0.1"
const ONE_PORT = /^[0-9]+$/

/**
 * The port the environment names, or the default. A value that is not a port is refused here
 * instead of being coerced: a dev stack on a port nobody asked for is harder to notice than a
 * failed launch that says which variable is wrong.
 */
function readPort(env) {
  const raw = env[DEV_PORT_ENV]
  if (raw === undefined || raw.length === 0) return DEFAULT_DEV_PORT
  if (!ONE_PORT.test(raw)) {
    throw new TypeError(`${DEV_PORT_ENV} is not a port number: ${JSON.stringify(raw)}`)
  }
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new TypeError(`${DEV_PORT_ENV} is outside 1-65535: ${raw}`)
  }
  return port
}

/**
 * The dev server's coordinates for one environment. Pure, so a caller can ask what a given
 * environment would produce without changing this process.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ readonly host: string, readonly port: number, readonly url: string }}
 */
export function devServer(env = process.env) {
  const port = readPort(env)
  return Object.freeze({ host: DEV_HOST, port, url: `http://${DEV_HOST}:${String(port)}` })
}

/** What this process' dev stack, window and backend allowlist run on. */
export const DEV_SERVER = devServer()
