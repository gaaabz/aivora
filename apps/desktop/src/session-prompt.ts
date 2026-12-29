import { request as httpRequest } from "node:http"
import {
  createSessionCommands,
  type Refused,
  type SessionPrompter,
  type SessionPromptRefusalCode,
} from "./session-commands.ts"

/**
 * The prompt, from main's side: one text out, one turn's outcome back.
 *
 * The renderer owns no socket, so pressing send is not a request the window makes; it is one it
 * asks main for. This file is main's whole part of it — one fixed path, this launch's bearer, the
 * renderer's Origin (so the backend's allowlist answers exactly as it does for every other route),
 * and the text verbatim. The renderer names no route, no session and no channel.
 *
 * ## Mirrored, not shared
 *
 * `/session/prompt` and the two bodies below live here because `apps/desktop` reaches the backend
 * over the wire, not through its modules: this is the same discipline `session-follow.ts` keeps for
 * the event stream. When the wire shapes are unified in `packages/contracts`, this module's local
 * copies are what goes away.
 *
 * ## Every way it can fail is a code
 *
 *  - `malformed_request` — the caller handed over something that is not a non-blank text, so
 *    nothing was sent at all,
 *  - `no_session_running` — the backend has not started, or started no agent,
 *  - `backend_unreachable` — the request could not be made,
 *  - `prompt_failed` — the answer was not readable, or none came within the bound,
 *  - and every code the session itself refused with, handed back unchanged.
 *
 * The bound is a ceiling, never pacing: a turn ends on its own events, so a long legitimate turn is
 * not cut by a clock — but a wedged channel cannot hang the window forever either.
 */

/** The default ceiling on one prompt's answer. Ten minutes: a bound, not a pace. */
export const SESSION_PROMPT_TIMEOUT_MS = 10 * 60 * 1000

export type {
  PromptOptions,
  QueueCommand,
  RespondAnswer,
  SessionCommandOutcome,
  SessionPromptBridge,
  SessionPrompter,
  SessionPromptOutcome,
  SessionPromptRefusal,
  SessionPromptRefusalCode,
} from "./session-commands.ts"
export { SESSION_PROMPT_PATH } from "./session-commands.ts"

export interface SessionPrompterOptions {
  /** This launch's loopback base URL, or `undefined` before the backend has started. */
  readonly baseUrl: () => string | undefined
  /** This launch's bearer, sent as `Authorization`. Never logged. */
  readonly token: () => string
  /** The renderer's Origin, so the backend's allowlist answers as it does for the renderer. */
  readonly origin: () => string
  /** How long one prompt may go unanswered before it is refused. */
  readonly timeoutMs?: number
  /** Where a failed prompt is reported. Defaults to silence: the caller also gets the refusal. */
  readonly onLog?: (line: string) => void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createSessionPrompter(options: SessionPrompterOptions): SessionPrompter {
  const log = options.onLog ?? (() => {})
  const timeoutMs = options.timeoutMs ?? SESSION_PROMPT_TIMEOUT_MS

  function refuse(code: SessionPromptRefusalCode, message: string): Refused {
    log(`session prompt refused (${code}): ${message}`)
    return { ok: false, refusal: { code, message } }
  }

  function post<T>(
    path: string,
    body: object,
    read: (body: string) => T | undefined,
  ): Promise<T | Refused> {
    const baseUrl = options.baseUrl()
    if (baseUrl === undefined) {
      return Promise.resolve(
        refuse(
          "no_session_running",
          "no session is running: the backend has not started, so there is nothing to prompt",
        ),
      )
    }

    return new Promise<T | Refused>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const settle = (outcome: T | Refused): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        resolve(outcome)
      }

      const payload = JSON.stringify(body)
      const request = httpRequest(
        new URL(path, baseUrl),
        {
          method: "POST",
          agent: false,
          headers: {
            authorization: `Bearer ${options.token()}`,
            origin: options.origin(),
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(payload)),
            accept: "application/json",
          },
        },
        (response) => {
          let received = ""
          response.setEncoding("utf8")
          response.on("data", (chunk: string) => {
            received += chunk
          })
          response.on("end", () => {
            const status = response.statusCode ?? 0
            const outcome = read(received)
            if (outcome === undefined) {
              settle(
                refuse(
                  "prompt_failed",
                  `the session prompt answered ${String(status)} with a body this app cannot read`,
                ),
              )
              return
            }
            settle(outcome)
          })
          response.on("error", () => {
            settle(refuse("prompt_failed", "the session prompt failed while it was being read"))
          })
        },
      )

      timer = setTimeout(() => {
        request.destroy()
        settle(
          refuse(
            "prompt_failed",
            `the session prompt did not answer within ${String(timeoutMs)}ms`,
          ),
        )
      }, timeoutMs)
      timer.unref()

      request.on("error", (error: unknown) => {
        settle(
          refuse(
            "backend_unreachable",
            `the session prompt could not be sent: ${messageOf(error)}`,
          ),
        )
      })
      request.end(payload)
    })
  }

  return createSessionCommands(post, log)
}
