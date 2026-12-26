import { request as httpRequest } from "node:http"

/**
 * The backend's event stream as a client reads it: a real loopback request, the frames parsed out
 * of the bytes, and the raw wire kept so two followers can be compared verbatim.
 *
 * Nothing here reaches into the backend: a test that reads this reads exactly what the window
 * would read, which is the only thing M4's stream promises.
 */

export interface Frame {
  readonly id?: string
  readonly event?: string
  readonly data: string
}

export interface SessionClient {
  readonly status: number
  readonly headers: Record<string, string | string[] | undefined>
  readonly frames: Frame[]
  /** Every byte this follower has read so far, so two followers can be compared verbatim. */
  readonly wire: () => string
  /** Resolves when the server closed the response, which is what "ended cleanly" means here. */
  readonly ended: Promise<void>
  release(): void
}

/** Frames are separated by a blank line; a partial block stays buffered for the next chunk. */
function parseFrames(text: string): { readonly frames: Frame[]; readonly rest: string } {
  const blocks = text.split("\n\n")
  const rest = blocks.pop() ?? ""
  const frames: Frame[] = []
  for (const block of blocks) {
    const frame: { id?: string; event?: string; data: string } = { data: "" }
    for (const line of block.split("\n")) {
      if (line.length === 0 || line.startsWith(":")) continue
      const separator = line.indexOf(":")
      if (separator === -1) continue
      const field = line.slice(0, separator)
      const value = line.slice(separator + 1).replace(/^ /, "")
      if (field === "id") frame.id = value
      else if (field === "event") frame.event = value
      else if (field === "data")
        frame.data = frame.data.length === 0 ? value : `${frame.data}\n${value}`
    }
    frames.push(frame)
  }
  return { frames, rest }
}

/** Opens one request and records its frames as they arrive. */
export function openSessionClient(
  port: number,
  path: string,
  headers: Record<string, string>,
  method = "GET",
): Promise<SessionClient> {
  return new Promise((resolve, reject) => {
    const frames: Frame[] = []
    let rest = ""
    let raw = ""
    const request = httpRequest({ host: "127.0.0.1", port, path, method, headers }, (response) => {
      let settle!: () => void
      const ended = new Promise<void>((resolveEnd) => {
        settle = resolveEnd
      })
      response.setEncoding("utf8")
      response.on("data", (chunk: string) => {
        raw += chunk
        const parsed = parseFrames(rest + chunk)
        rest = parsed.rest
        frames.push(...parsed.frames)
      })
      response.on("end", () => settle())
      response.on("close", () => settle())
      response.on("error", () => settle())
      resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        frames,
        wire: () => raw,
        ended,
        release: () => request.destroy(),
      })
    })
    request.on("error", reject)
    request.end()
  })
}
