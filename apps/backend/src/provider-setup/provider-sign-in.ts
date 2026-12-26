import { InstallError } from "../managed-install.ts"
import { type DetectedProviderId, PROVIDER_MANIFEST } from "../providers/catalog.ts"
import type { EnvMap } from "../providers/instance-environment.ts"
import { killTree, launchCli } from "../providers/probe-cli.ts"

export const SIGN_IN_TIMEOUT_MS = 10 * 60_000
const MAX_OUTPUT_LENGTH = 32_768

const LOGIN_ARGS: Readonly<Record<DetectedProviderId, readonly string[]>> = {
  claude: ["auth", "login"],
  codex: ["login"],
}

const LOGIN_HOSTS: Readonly<Record<DetectedProviderId, RegExp>> = {
  claude: /(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/,
  codex: /(^|\.)openai\.com$/,
}

const ESC = String.fromCharCode(27)
const TERMINAL_STYLE = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g")

export function signInUrl(driver: DetectedProviderId, output: string): string | undefined {
  return output
    .replace(TERMINAL_STYLE, "")
    .match(/https:\/\/\S+(?=\s)/g)
    ?.find((text) => {
      const url = URL.parse(text)
      return url !== null && url.username === "" && LOGIN_HOSTS[driver].test(url.hostname)
    })
}

export interface SignIn {
  readonly done: Promise<void>
  sendCode(code: string): void
}

export interface SignInOptions {
  readonly driver: DetectedProviderId
  readonly program: string
  readonly env: EnvMap
  readonly signal: AbortSignal
  readonly onUrl: (url: string) => void
  readonly timeoutMs?: number
}

export function startSignIn(options: SignInOptions): SignIn {
  const { driver, signal } = options
  const { displayName } = PROVIDER_MANIFEST[driver]
  const child = launchCli(options.program, LOGIN_ARGS[driver], options.env)
  const expired = AbortSignal.timeout(options.timeoutMs ?? SIGN_IN_TIMEOUT_MS)
  const stop = () => killTree(child)
  let output = ""
  let shown = false
  const read = (chunk: string): void => {
    if (shown) return
    output = `${output}${chunk}`.slice(-MAX_OUTPUT_LENGTH)
    const url = signInUrl(driver, output)
    if (url === undefined) return
    shown = true
    options.onUrl(url)
  }
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding("utf8")
    stream?.on("data", read)
  }
  child.stdin?.on("error", () => undefined)
  const done = new Promise<void>((resolve, reject) => {
    child.once("error", () =>
      reject(new InstallError(`${displayName} no arrancó. Vuelve a instalarlo e inténtalo.`)),
    )
    child.once("close", (code) => {
      if (code === 0) resolve()
      else if (expired.aborted) {
        reject(new InstallError("Pasó demasiado tiempo sin terminar en el navegador."))
      } else {
        reject(
          new InstallError(
            `${displayName} no confirmó la sesión. Pulsa «Iniciar sesión» y termina los pasos en el navegador.`,
          ),
        )
      }
    })
  }).finally(() => {
    signal.removeEventListener("abort", stop)
    expired.removeEventListener("abort", stop)
  })
  if (signal.aborted) stop()
  signal.addEventListener("abort", stop, { once: true })
  expired.addEventListener("abort", stop, { once: true })
  return { done, sendCode: (code) => void child.stdin?.write(`${code}\n`) }
}
