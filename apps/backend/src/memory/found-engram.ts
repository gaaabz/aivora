import { execFile } from "node:child_process"
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import { promisify } from "node:util"
import { resolveBinary, VERSION_PROBE_TIMEOUT_MS } from "../providers/probe-cli.ts"
import { engramEnvironment } from "./engram-engine.ts"

export interface EngramProgram {
  readonly file: string
  readonly version?: string
}

type Env = Record<string, string | undefined>

const run = promisify(execFile)

function usualFolders(env: Env): string[] {
  const user = homedir()
  const go = [
    ...(env.GOBIN ? [env.GOBIN] : []),
    ...(env.GOPATH ?? "").split(delimiter).flatMap((path) => (path ? [join(path, "bin")] : [])),
    join(user, "go", "bin"),
  ]
  if (process.platform === "win32") {
    return [
      ...go,
      join(env.SCOOP || join(user, "scoop"), "shims"),
      join(env.SCOOP_GLOBAL || join(env.ProgramData ?? "C:\\ProgramData", "scoop"), "shims"),
    ]
  }
  return [
    ...go,
    join(user, ".local", "bin"),
    "/opt/homebrew/bin",
    "/home/linuxbrew/.linuxbrew/bin",
    "/usr/local/bin",
  ]
}

export function realProgram(path: string): string {
  const shim = path.replace(/\.exe$/i, ".shim")
  const target =
    shim !== path && existsSync(shim)
      ? /^\s*path\s*=\s*"?([^"\r\n]+?)"?\s*$/m.exec(readFileSync(shim, "utf8"))?.[1]
      : undefined
  return realpathSync.native(target ?? path)
}

export async function findEngram(
  home: string,
  signal: AbortSignal,
  env: Env = process.env,
): Promise<EngramProgram | undefined> {
  const path = env.PATH ?? env.Path ?? env.path ?? ""
  const found = resolveBinary(process.platform === "win32" ? "engram.exe" : "engram", {
    PATHEXT: "",
    PATH: [path, ...usualFolders(env)].join(delimiter),
  })
  if (found === undefined) return undefined
  try {
    const file = realProgram(found)
    const { stdout } = await run(file, ["version"], {
      cwd: home,
      env: engramEnvironment(env, home, join(home, ".engram")),
      timeout: VERSION_PROBE_TIMEOUT_MS,
      killSignal: "SIGKILL",
      signal,
      windowsHide: true,
    })
    const version = /^engram v?(\d+\.\d+\.\d+)\s*$/.exec(stdout)?.[1]
    return { file, ...(version === undefined ? {} : { version }) }
  } catch (cause) {
    if (!signal.aborted) {
      process.stderr.write(`aivora-backend: engram did not say its version (${String(cause)})\n`)
    }
    return { file: found }
  }
}
