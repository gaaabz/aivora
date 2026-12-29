import { type ChildProcess, spawn } from "node:child_process"
import { mkdirSync } from "node:fs"
import { constants, setPriority } from "node:os"
import { join } from "node:path"
import type { Readable, Writable } from "node:stream"
import { StringDecoder } from "node:string_decoder"
import { type Fields, isFields } from "../agent-tools/agent-tool.ts"
import { killTree } from "../providers/probe-cli.ts"

const SEPARATOR = "\0"
const FLAGS = [
  "--remote-debugging-pipe",
  "--no-first-run",
  "--no-default-browser-check",
  "--no-pings",
  "--disable-background-networking",
  "--disable-breakpad",
  "--disable-component-update",
  "--disable-default-apps",
  "--disable-domain-reliability",
  "--disable-extensions",
  "--disable-gpu",
  "--disable-sync",
  "--force-color-profile=srgb",
  "--hide-scrollbars",
  "--host-resolver-rules=MAP * ~NOTFOUND",
  "--mute-audio",
  "--use-mock-keychain",
]

export interface ChromePage {
  call(method: string, params?: Fields): Promise<Fields>
  on(method: string, listener: (params: Fields) => void): void
}

interface Pending {
  readonly resolve: (result: Fields) => void
  readonly reject: (error: Error) => void
}

function browserEnvironment(temporary: string): Record<string, string> {
  const { SystemRoot, SystemDrive, windir } = process.env
  const system = Object.entries({ SystemRoot, SystemDrive, windir }).filter(
    (entry): entry is [string, string] => entry[1] !== undefined,
  )
  return {
    ...Object.fromEntries(system),
    TEMP: temporary,
    TMP: temporary,
    LOCALAPPDATA: temporary,
    USERPROFILE: temporary,
    HOME: temporary,
    TMPDIR: temporary,
  }
}

function closed(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    child.once("error", () => resolve())
    child.once("close", () => resolve())
  })
}

export async function withChromePage<T>(
  { executable, job }: { readonly executable: string; readonly job: string },
  signal: AbortSignal,
  work: (page: ChromePage) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted()
  const temporary = join(job, "temp")
  mkdirSync(temporary, { recursive: true })
  const child = spawn(
    executable,
    [...FLAGS, `--user-data-dir=${join(job, "profile")}`, "about:blank"],
    {
      cwd: job,
      env: browserEnvironment(temporary),
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  )
  const ended = closed(child)
  try {
    if (child.pid !== undefined) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {}
  const input = child.stdio[3] as Writable
  const output = child.stdio[4] as Readable
  const pending = new Map<number, Pending>()
  const listeners = new Map<string, (params: Fields) => void>()
  let gone: Error | undefined
  let count = 0

  const leave = (reason: Error): void => {
    gone ??= reason
    for (const { reject } of pending.values()) reject(gone)
    pending.clear()
  }
  const onAbort = (): void => {
    leave(signal.reason instanceof Error ? signal.reason : new Error("the work was stopped"))
    killTree(child)
  }
  void ended.then(() => leave(new Error("the browser closed")))
  input.on("error", leave)
  output.on("error", leave)

  const decoder = new StringDecoder("utf8")
  let partial: string[] = []
  output.on("data", (chunk: Buffer) => {
    const parts = decoder.write(chunk).split(SEPARATOR)
    for (const [index, part] of parts.entries()) {
      partial.push(part)
      if (index === parts.length - 1) break
      receive(partial.join(""))
      partial = []
    }
  })

  function receive(text: string): void {
    let message: unknown
    try {
      message = JSON.parse(text)
    } catch {
      leave(new Error("the browser sent an unreadable message"))
      return
    }
    if (!isFields(message)) return
    const params = isFields(message.params) ? message.params : {}
    if (typeof message.method === "string") {
      listeners.get(message.method)?.(params)
      return
    }
    const waiting = pending.get(Number(message.id))
    pending.delete(Number(message.id))
    if (isFields(message.error)) waiting?.reject(new Error(String(message.error.message)))
    else waiting?.resolve(isFields(message.result) ? message.result : {})
  }

  function send(method: string, params: Fields, sessionId?: string): Promise<Fields> {
    if (gone !== undefined) return Promise.reject(gone)
    count += 1
    const id = count
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      input.write(
        JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }) +
          SEPARATOR,
      )
    })
  }

  signal.addEventListener("abort", onAbort, { once: true })
  try {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" })
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true })
    return await work({
      call: (method, params = {}) => send(method, params, String(sessionId)),
      on: (method, listener) => void listeners.set(method, listener),
    })
  } finally {
    signal.removeEventListener("abort", onAbort)
    killTree(child)
    await ended
  }
}
