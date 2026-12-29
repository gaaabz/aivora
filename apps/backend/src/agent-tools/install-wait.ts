import { setTimeout as sleep } from "node:timers/promises"
import {
  PART_SYSTEMS,
  type SuitePart,
  suitePart,
  type UserInputAnswers,
  type UserQuestion,
} from "@aivora/contracts"
import { LibraryError } from "../library/library-store.ts"
import { MissingPartError, type VideoSuite } from "../videos/video-suite.ts"
import { AgentToolError } from "./agent-tool.ts"

const NAMES: Readonly<Record<SuitePart, string>> = {
  browser: "el navegador que crea las imágenes diseñadas",
  video: "las herramientas de vídeo",
  ffmpeg: "FFmpeg, que edita vídeo y audio",
  speech: "el motor de voz",
}

const DEFAULT_TIMING = { pollMs: 1_000, waitMs: 30 * 60_000 }

export interface InstallWaitOptions {
  readonly suite: Pick<VideoSuite, "status">
  readonly ask: (
    threadId: string,
    questions: readonly UserQuestion[],
    signal: AbortSignal,
  ) => Promise<UserInputAnswers | null>
  readonly timing?: Partial<typeof DEFAULT_TIMING> | undefined
}

export interface InstallWait {
  installed(threadId: string, part: SuitePart, signal: AbortSignal): Promise<void>
  forget(threadId: string): void
}

export function missingPart(error: unknown): SuitePart | undefined {
  if (error instanceof MissingPartError) return error.part
  return error instanceof LibraryError && error.code === "converter_missing" ? "ffmpeg" : undefined
}

function questionOf(part: SuitePart): UserQuestion {
  return {
    id: "install",
    header: "Instalación",
    question: `Para seguir hace falta instalar ${NAMES[part]}.`,
    options: [],
    allowCustomAnswer: false,
    required: true,
    install: { part },
  }
}

export function createInstallWait({ suite, ask, timing }: InstallWaitOptions): InstallWait {
  const { pollMs, waitMs } = { ...DEFAULT_TIMING, ...timing }
  const waits = new Map<string, Map<SuitePart, Promise<void>>>()

  async function wait(threadId: string, part: SuitePart, signal: AbortSignal): Promise<void> {
    if (!suitePart(suite.status(), part).supported) {
      throw new AgentToolError(
        "video_unsupported",
        `Este equipo no es compatible con ${NAMES[part]}: solo funciona en ${PART_SYSTEMS[part]}. Díselo a la persona y termina lo que puedas sin eso.`,
      )
    }
    const card = new AbortController()
    let declined = false
    const close = () => {
      declined = true
    }
    const closed = ask(threadId, [questionOf(part)], AbortSignal.any([signal, card.signal])).then(
      close,
      close,
    )
    let shown = ""
    let since = Date.now()
    try {
      for (;;) {
        signal.throwIfAborted()
        const status = suite.status()
        if (suitePart(status, part).install.state === "installed") return
        if (declined) {
          throw new AgentToolError(
            "install_declined",
            `La persona no quiso instalar ahora ${NAMES[part]}. Termina lo que puedas sin eso, explica qué quedó sin hacer y no lo pidas otra vez en esta respuesta.`,
          )
        }
        const now = JSON.stringify(
          [status, status.browser, status.ffmpeg, status.speech].map(({ install }) => install),
        )
        if (now !== shown) {
          shown = now
          since = Date.now()
        } else if (Date.now() - since > waitMs) {
          throw new AgentToolError(
            "install_slow",
            `La persona no respondió a tiempo y no se instaló ${NAMES[part]}. Termina lo que puedas sin eso y explica qué quedó sin hacer.`,
          )
        }
        await Promise.race([sleep(pollMs, undefined, { signal }).catch(() => undefined), closed])
      }
    } finally {
      card.abort()
    }
  }

  return {
    installed(threadId, part, signal) {
      const known = waits.get(threadId) ?? new Map<SuitePart, Promise<void>>()
      waits.set(threadId, known)
      const waiting = known.get(part)
      if (waiting !== undefined) return waiting
      const done = wait(threadId, part, signal).then(() => {
        known.delete(part)
      })
      known.set(part, done)
      return done
    },
    forget(threadId) {
      waits.delete(threadId)
    },
  }
}
