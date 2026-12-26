import { readFile } from "node:fs/promises"
import { AgentToolError, type Fields, isFields } from "../agent-tools/agent-tool.ts"
import { PROVIDER_MANIFEST } from "../providers/catalog.ts"
import { codexLimits } from "../providers/codex/codex-items.ts"
import {
  type CodexConnection,
  type CodexEnv,
  connectCodex,
  handshake,
  waitForExit,
} from "../providers/codex/codex-server.ts"
import { resolveBinary } from "../providers/probe-cli.ts"
import type { ProviderSettingsStore } from "../providers/settings-store.ts"

export const IMAGE_TURN_TIMEOUT_MS = 5 * 60 * 1000
const REQUEST_TIMEOUT_MS = 30_000
const FEATURE_PAGE = 1000
const REASON_LENGTH = 300
const API_KEY_VARIABLE = /^OPENAI_|API_KEY/i

export interface DrawRequest {
  readonly brief: string
  readonly cwd: string
  readonly references?: readonly string[]
}

export type DrawImage = (request: DrawRequest, signal: AbortSignal) => Promise<Buffer>

export interface CodexImageOptions {
  readonly settings: Pick<ProviderSettingsStore, "instances" | "runtime">
  readonly env?: CodexEnv
  readonly timeoutMs?: number
}

const MESSAGES = {
  codex_disabled:
    "Las imágenes se crean con Codex y Codex está desactivado. Actívalo en los ajustes de Aivora.",
  codex_missing:
    "Las imágenes se crean con Codex y no se encontró en este equipo. Instala Codex e inicia sesión con ChatGPT.",
  codex_signed_out:
    "Las imágenes se crean con Codex y no hay una sesión iniciada. Inicia sesión en Codex con ChatGPT.",
  chatgpt_required:
    "Codex no está conectado con una cuenta de ChatGPT. Aivora no crea imágenes con una clave de pago por uso: inicia sesión en Codex con ChatGPT.",
  free_plan:
    "El plan Free de ChatGPT no incluye la creación de imágenes. Hace falta un plan de pago.",
  images_disabled:
    "La creación de imágenes está desactivada en Codex. Activa la función image_generation en su configuración.",
  timed_out: "Codex tardó demasiado en crear la imagen. Inténtalo de nuevo.",
  codex_failed: "Codex se detuvo antes de crear la imagen. Inténtalo de nuevo.",
} as const

function fail(code: keyof typeof MESSAGES): AgentToolError {
  return new AgentToolError(code, MESSAGES[code])
}

function fieldsOf(value: unknown): Fields {
  return isFields(value) ? value : {}
}

function withReason(message: string, reason: unknown): string {
  const text = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim() : ""
  return text === "" ? message : `${message} Motivo: ${text.slice(0, REASON_LENGTH)}`
}

function quotaError(resetsAt: string | undefined): AgentToolError {
  const base = "Tu cuenta de ChatGPT no tiene cupo para crear más imágenes."
  if (resetsAt === undefined) return new AgentToolError("no_quota", base)
  const when = new Date(resetsAt).toLocaleString("es", {
    dateStyle: "long",
    timeStyle: "short",
  })
  return new AgentToolError("no_quota", `${base} El cupo se renueva el ${when}.`)
}

function turnText(brief: string): string {
  return [
    "Use your built-in image generation tool exactly once, passing every attached image, in the same order, as an input image.",
    "Send everything below the line as the prompt, word for word and complete: do not summarise, reorder, translate, correct or add anything. The texts in quotation marks stay exactly as written. Do nothing else.",
    "---",
    brief,
  ].join("\n")
}

export function createCodexImageSource(options: CodexImageOptions): DrawImage {
  const env = options.env ?? process.env

  function launchConfig() {
    const enabled = options.settings
      .instances()
      .filter((instance) => instance.driver === "codex" && instance.enabled)
    const instance = enabled.find((candidate) => candidate.isDefault) ?? enabled[0]
    if (instance === undefined) throw fail("codex_disabled")
    const config = options.settings.runtime(instance.instanceId, env)
    if (resolveBinary(config.command, config.env) === undefined) throw fail("codex_missing")
    return {
      command: config.command,
      launchArgs: config.launchArgs,
      env: Object.fromEntries(
        Object.entries(config.env).filter(([name]) => !API_KEY_VARIABLE.test(name)),
      ),
    }
  }

  return async (request, cancelled) => {
    cancelled.throwIfAborted()
    const config = launchConfig()
    const signal = AbortSignal.any([
      cancelled,
      AbortSignal.timeout(options.timeoutMs ?? IMAGE_TURN_TIMEOUT_MS),
    ])
    let said = ""
    let threadId = ""
    let settle: (outcome: { readonly item: Fields } | { readonly turn: Fields }) => void
    let drop: (error: Error) => void
    const drawn = new Promise<{ readonly item: Fields } | { readonly turn: Fields }>(
      (resolve, reject) => {
        settle = resolve
        drop = reject
      },
    )
    drawn.catch(() => undefined)

    const connection: CodexConnection = connectCodex({
      env: config.env,
      binaryPath: config.command,
      launchArgs: config.launchArgs,
      onNotification: (method, params) => {
        const fields = fieldsOf(params)
        if (threadId === "" || fields.threadId !== threadId) return
        if (method === "turn/completed") settle({ turn: fieldsOf(fields.turn) })
        if (method !== "item/completed") return
        const item = fieldsOf(fields.item)
        if (item.type === "imageGeneration") settle({ item })
        if (item.type === "agentMessage" && typeof item.text === "string") said = item.text
      },
      onClose: () => drop(fail("codex_failed")),
    })
    const call = async (method: string, params: unknown): Promise<Fields> =>
      fieldsOf(await connection.client.request(method, params, REQUEST_TIMEOUT_MS))
    const stop = () => {
      connection.kill()
      connection.client.close("image cancelled")
    }
    signal.addEventListener("abort", stop, { once: true })

    async function requireImages(): Promise<void> {
      const account = (await call("account/read", { refreshToken: false })).account
      if (!isFields(account)) throw fail("codex_signed_out")
      if (account.type !== "chatgpt") throw fail("chatgpt_required")
      if (account.planType === "free") throw fail("free_plan")
      const { data } = await call("experimentalFeature/list", { limit: FEATURE_PAGE })
      const features = Array.isArray(data) ? data.filter(isFields) : []
      if (features.some(({ name, enabled }) => name === "image_generation" && enabled === false)) {
        throw fail("images_disabled")
      }
    }

    async function openThread(): Promise<string> {
      const { config: current } = await call("config/read", {})
      const servers = Object.keys(fieldsOf(fieldsOf(current).mcp_servers))
      const started = await call("thread/start", {
        model: PROVIDER_MANIFEST.codex.defaultModel,
        modelProvider: "openai",
        cwd: request.cwd,
        ephemeral: true,
        approvalPolicy: "never",
        sandbox: "read-only",
        environments: [],
        config: {
          web_search: "disabled",
          "features.apps": false,
          "features.hooks": false,
          "features.plugins": false,
          ...Object.fromEntries(servers.map((name) => [`mcp_servers.${name}.enabled`, false])),
        },
      })
      if (started.modelProvider !== "openai") throw fail("chatgpt_required")
      const id = fieldsOf(started.thread).id
      if (typeof id !== "string" || id === "") throw fail("codex_failed")
      return id
    }

    async function quota(resetsAt?: unknown): Promise<AgentToolError> {
      if (typeof resetsAt === "number") return quotaError(new Date(resetsAt * 1000).toISOString())
      const limits = await call("account/rateLimits/read", undefined).catch((): Fields => ({}))
      return quotaError(
        codexLimits(limits.rateLimits).find((window) => window.status === "rejected")?.resetsAt,
      )
    }

    async function draw(): Promise<Buffer> {
      await handshake(connection.client, REQUEST_TIMEOUT_MS)
      await requireImages()
      threadId = await openThread()
      await call("turn/start", {
        threadId,
        effort: "low",
        input: [
          { type: "text", text: turnText(request.brief), text_elements: [] },
          ...(request.references ?? []).map((path) => ({ type: "localImage", path })),
        ],
      })
      const outcome = await drawn
      if ("turn" in outcome) {
        const error = fieldsOf(outcome.turn.error)
        if (error.codexErrorInfo === "usageLimitExceeded") throw await quota()
        throw outcome.turn.status === "completed"
          ? new AgentToolError("no_image", withReason("Codex terminó sin crear la imagen.", said))
          : new AgentToolError(
              "codex_failed",
              withReason("Codex no pudo crear la imagen.", error.message),
            )
      }
      const { failure, savedPath } = outcome.item
      if (isFields(failure) && failure.type === "usageLimitExceeded") {
        throw await quota(failure.resetsAt)
      }
      if (typeof savedPath !== "string") {
        throw new AgentToolError("no_image", withReason("Codex no guardó la imagen.", said))
      }
      return readFile(savedPath)
    }

    try {
      return await draw()
    } catch (error) {
      cancelled.throwIfAborted()
      if (signal.aborted) throw fail("timed_out")
      throw error instanceof AgentToolError ? error : fail("codex_failed")
    } finally {
      signal.removeEventListener("abort", stop)
      stop()
      await waitForExit(connection)
    }
  }
}
