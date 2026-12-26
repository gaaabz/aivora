import type {
  BrowserAgentAction,
  BrowserAgentArguments,
  BrowserAgentResult,
  BrowserOutcome,
  BrowserRequest,
  CapturedPost,
  ReferenceSource,
  SocialNetwork,
  UserInputAnswers,
  UserQuestion,
} from "@aivora/contracts"
import { AgentToolError, ToolPreview } from "../agent-tools/agent-tool.ts"
import type { BrowserChannel } from "../browser-channel.ts"
import { UNTRUSTED_PAGE_TEXT_LABEL } from "../browser-tools.ts"
import type { BrowserLease } from "./browser-lease.ts"

const NAMES: Readonly<Record<SocialNetwork, string>> = {
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
}
const SITE = /^(?:(?:www|m|mobile|web|[a-z]{2}-[a-z]{2})\.)?(instagram|facebook|tiktok)\.com$/
const MAX_OPENS = 4
const MAX_MISSES = 5
const CLEAR_POLLS = 2
const LISTED_TEXT = 160

const DEFAULT_TIMING = {
  pollMs: 1_000,
  settleMs: 1_500,
  graceMs: 3_000,
  waitMs: 10 * 60_000,
  maxSteps: 40,
}

export interface BrowsingOptions {
  readonly channel: Pick<BrowserChannel, "call">
  readonly lease: BrowserLease
  readonly ask: (
    threadId: string,
    questions: readonly UserQuestion[],
    signal: AbortSignal,
  ) => Promise<UserInputAnswers | null>
  readonly savePost: (post: unknown) => Promise<"saved" | "completed" | "repeated">
  readonly timing?: Partial<typeof DEFAULT_TIMING>
}

export interface Visit {
  readonly threadId: string
  readonly clientId: string
  readonly runId?: string | undefined
  readonly signal: AbortSignal
}

export interface Browsing {
  open(visit: Visit, url: unknown): Promise<ToolPreview>
  look(visit: Visit): Promise<ToolPreview>
  click(visit: Visit, captureId: unknown, x: unknown, y: unknown): Promise<ToolPreview>
  scroll(visit: Visit, direction: unknown): Promise<ToolPreview>
  back(visit: Visit): Promise<ToolPreview>
  save(visit: Visit, source: ReferenceSource, links: readonly string[]): Promise<unknown>
  release(threadId: string): void
}

interface Session {
  readonly threadId: string
  readonly clientId: string
  steps: number
  network: SocialNetwork
  ended?: AgentToolError
  queue: Promise<unknown>
}

interface Card {
  readonly need: BrowserRequest["need"]
  readonly dismissed: Promise<void>
  isDismissed(): boolean
  close(): void
}

const REFUSED_SITE =
  "El navegador solo abre páginas de Instagram, Facebook y TikTok. Para otras páginas usa la búsqueda web. Si es un enlace corto, pide el enlace completo."

const ENDED = {
  dismissed:
    "La persona no quiso seguir en el navegador. Dilo y no lo vuelvas a abrir sin que lo pida.",
  slow: "La persona no respondió a tiempo, así que el navegador se soltó. Explícalo y pide que lo intente de nuevo cuando pueda.",
  closed:
    "La persona cerró el navegador. Para, cuenta lo que ya viste y no lo abras otra vez sin que lo pida.",
  limited:
    "La red muestra un límite o un aviso. Para aquí, díselo a la persona y no lo intentes otra vez.",
  steps: "Llegaste al máximo de pasos de esta respuesta. Cuenta lo que ya viste.",
} as const

export function socialUrl(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined
  const typed = input.trim()
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(typed) ? typed : `https://${typed}`)
  } catch {
    return undefined
  }
  const site = SITE.exec(url.hostname)?.[1]
  return site === undefined ? undefined : `https://www.${site}.com${url.pathname}${url.search}`
}

function networkOf(url: string): SocialNetwork {
  const site = SITE.exec(new URL(url).hostname)?.[1]
  return site === "facebook" || site === "tiktok" ? site : "instagram"
}

function questionOf(request: BrowserRequest): UserQuestion {
  const network = NAMES[request.network]
  const text = {
    show: "El agente necesita que veas el navegador para seguir.",
    permission: `¿Permites abrir ${network} en el navegador de este cliente?`,
    sign_in: `Inicia sesión en ${network} para que el agente siga.`,
    captcha: `Completa la comprobación de ${network} para que el agente siga.`,
  }[request.need]
  return {
    id: "browser",
    header: "Navegador",
    question: text,
    options: [],
    allowCustomAnswer: false,
    required: true,
    browser: request,
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = (): void => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop)
      resolve()
    }, ms)
    if (signal.aborted) stop()
    else signal.addEventListener("abort", stop, { once: true })
  })
}

function orAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(signal.reason)
    if (signal.aborted) stop()
    else signal.addEventListener("abort", stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop))
  })
}

export function createBrowsing(options: BrowsingOptions): Browsing {
  const { channel, lease, ask } = options
  const { pollMs, settleMs, graceMs, waitMs, maxSteps } = { ...DEFAULT_TIMING, ...options.timing }
  const sessions = new Map<string, Session>()

  function free({ threadId, clientId }: Session): void {
    lease.release(threadId)
    void channel.call("agent", { action: "release", threadId }, clientId)
  }

  function end(session: Session, why: keyof typeof ENDED): AgentToolError {
    session.ended = new AgentToolError(`browser_${why}`, ENDED[why])
    free(session)
    return session.ended
  }

  async function send(
    { threadId, clientId, signal }: Visit,
    session: Session,
    action: BrowserAgentAction,
    extra: Partial<BrowserAgentArguments> = {},
  ): Promise<BrowserOutcome> {
    signal.throwIfAborted()
    const outcome = await orAborted(
      channel.call("agent", { action, threadId, ...extra }, clientId),
      signal,
    )
    if (!outcome.ok && outcome.refusal.code === "browser_closed") throw end(session, "closed")
    return outcome
  }

  function resultOf(outcome: BrowserOutcome): BrowserAgentResult {
    if (!outcome.ok) throw new AgentToolError(outcome.refusal.code, outcome.refusal.message)
    if (outcome.result.operation !== "agent") {
      throw new AgentToolError("browser_unavailable", "El navegador no respondió.")
    }
    return outcome.result
  }

  function openCard(visit: Visit, session: Session, need: BrowserRequest["need"]): Card {
    const controller = new AbortController()
    const { clientId, threadId, signal } = visit
    let gone = false
    const dismissed = ask(
      threadId,
      [questionOf({ need, clientId, network: session.network })],
      AbortSignal.any([signal, controller.signal]),
    ).then(() => {
      gone = !controller.signal.aborted
    })
    dismissed.catch(() => undefined)
    return { need, dismissed, isDismissed: () => gone, close: () => controller.abort() }
  }

  async function ready(visit: Visit, session: Session, target?: string): Promise<void> {
    const started = Date.now()
    let card: Card | undefined
    let opens = 0
    let opened = target === undefined
    let misses = 0
    let clear = 0
    let signedIn = false
    try {
      for (;;) {
        const outcome = await send(visit, session, "state", {
          start: true,
          ...(target === undefined ? {} : { url: target }),
        })
        if (Date.now() - started > waitMs) throw end(session, "slow")
        if (!outcome.ok) {
          misses += 1
          if (outcome.refusal.code !== "timeout" || misses > MAX_MISSES) resultOf(outcome)
          await pause(pollMs, visit.signal)
          continue
        }
        misses = 0
        const state = resultOf(outcome)
        const need: BrowserRequest["need"] | undefined = !state.visible
          ? "show"
          : !opened && !state.allowed
            ? "permission"
            : opened && (state.page === "sign_in" || state.page === "captcha")
              ? state.page
              : undefined
        if (
          card !== undefined &&
          card.need !== need &&
          (need !== undefined || card.need === "show" || card.need === "permission")
        ) {
          card.close()
          card = undefined
        }
        if (need !== undefined) {
          clear = 0
          signedIn ||= need === "sign_in"
          if (need !== "show" || Date.now() - started >= graceMs) {
            card ??= openCard(visit, session, need)
          }
          await Promise.race([pause(pollMs, visit.signal), ...(card ? [card.dismissed] : [])])
          visit.signal.throwIfAborted()
          if (card?.isDismissed()) throw end(session, "dismissed")
          continue
        }
        if (card !== undefined) {
          clear += 1
          if (clear < CLEAR_POLLS) {
            await pause(pollMs, visit.signal)
            continue
          }
          card.close()
          card = undefined
        }
        if (signedIn && target !== undefined) {
          signedIn = false
          opened = false
        }
        if (opened && state.page === "none" && target !== undefined) opened = false
        if (!opened && target !== undefined) {
          opens += 1
          if (opens > MAX_OPENS) {
            throw new AgentToolError("load_failed", "La página no se pudo abrir.")
          }
          const answer = await send(visit, session, "open", { url: target })
          const hidden = !answer.ok && answer.refusal.code === "not_visible"
          const slow = !answer.ok && ["load_failed", "timeout"].includes(answer.refusal.code)
          if (!slow && !hidden) resultOf(answer)
          opened = !hidden
          await pause(settleMs, visit.signal)
          continue
        }
        if (state.page === "none") {
          throw new AgentToolError("page_closed", "La página se cerró. Ábrela otra vez.")
        }
        return
      }
    } finally {
      card?.close()
    }
  }

  async function show(
    visit: Visit,
    session: Session,
    { target, clicked }: { target?: string; clicked?: unknown } = {},
  ): Promise<ToolPreview> {
    for (let attempt = 0; attempt < MAX_OPENS; attempt += 1) {
      await ready(visit, session, attempt === 0 ? target : undefined)
      const outcome = await send(visit, session, "look")
      if (!outcome.ok && ["not_visible", "timeout"].includes(outcome.refusal.code)) continue
      const { page, url, look } = resultOf(outcome)
      if (page === "limited") throw end(session, "limited")
      if (page === "not_readable") {
        throw new AgentToolError(
          "page_not_readable",
          "Esta página no se puede mirar: es privada, de ajustes o para publicar. Vuelve atrás o abre otra.",
        )
      }
      if (look === undefined) continue
      const { image, ...seen } = look
      return new ToolPreview(
        {
          page: url,
          ...(clicked === undefined ? {} : { clicked }),
          ...seen,
          note: UNTRUSTED_PAGE_TEXT_LABEL,
        },
        Buffer.from(image, "base64"),
      )
    }
    throw new AgentToolError("load_failed", "La página no terminó de cargar. Mira otra vez.")
  }

  async function step<T>(
    visit: Visit,
    work: (session: Session) => Promise<T>,
    first?: SocialNetwork,
  ): Promise<T> {
    const { threadId, clientId, runId, signal } = visit
    if (runId === undefined) {
      throw new AgentToolError("not_running", "Esta respuesta ya terminó.")
    }
    const known = sessions.get(threadId)
    if (known === undefined && first === undefined) {
      throw new AgentToolError("page_closed", "Abre primero una página en el navegador.")
    }
    if (known?.ended !== undefined) throw known.ended
    if (!lease.take(threadId)) {
      throw new AgentToolError(
        "browser_busy",
        "Otra conversación o una publicación está usando el navegador. Díselo a la persona y no esperes.",
      )
    }
    const session: Session = known ?? {
      threadId,
      clientId,
      steps: 0,
      network: first ?? "instagram",
      queue: Promise.resolve(),
    }
    sessions.set(threadId, session)
    const run = session.queue.then(async () => {
      signal.throwIfAborted()
      if (session.ended !== undefined) throw session.ended
      session.steps += 1
      if (session.steps > maxSteps) throw end(session, "steps")
      session.network = first ?? session.network
      return work(session)
    })
    session.queue = run.catch(() => undefined)
    return run
  }

  return {
    open(visit, input) {
      const url = socialUrl(input)
      if (url === undefined) {
        return Promise.reject(new AgentToolError("page_not_allowed", REFUSED_SITE, "url"))
      }
      return step(visit, (session) => show(visit, session, { target: url }), networkOf(url))
    },
    look: (visit) => step(visit, (session) => show(visit, session)),
    click: (visit, captureId, x, y) =>
      step(visit, async (session) => {
        if (typeof captureId !== "number" || typeof x !== "number" || typeof y !== "number") {
          throw new AgentToolError("malformed_request", "Envía captureId, x e y como números.")
        }
        const { clicked } = resultOf(await send(visit, session, "click", { captureId, x, y }))
        await pause(settleMs, visit.signal)
        return show(visit, session, { clicked })
      }),
    scroll: (visit, direction) =>
      step(visit, async (session) => {
        resultOf(
          await send(visit, session, "scroll", { direction: direction === "up" ? "up" : "down" }),
        )
        await pause(settleMs, visit.signal)
        return show(visit, session)
      }),
    back: (visit) =>
      step(visit, async (session) => {
        resultOf(await send(visit, session, "back"))
        await pause(settleMs, visit.signal)
        return show(visit, session)
      }),
    save: (visit, source, links) =>
      step(visit, async (session) => {
        await ready(visit, session)
        const { posts } = resultOf(await send(visit, session, "posts"))
        if (posts === undefined) {
          throw new AgentToolError("page_not_readable", "Aquí no hay publicaciones para guardar.")
        }
        if (!posts.ok) throw new AgentToolError("not_saved", posts.message)
        const wanted: readonly CapturedPost[] = posts.choose
          ? posts.posts.filter(({ link }) => link !== undefined && links.includes(link))
          : posts.posts
        if (wanted.length === 0) {
          return {
            saved: [],
            visible: posts.posts.map(({ text, link }) => ({
              link,
              text: text.slice(0, LISTED_TEXT),
            })),
            note: UNTRUSTED_PAGE_TEXT_LABEL,
          }
        }
        const saved = []
        for (const { image, text, link, gaps } of wanted) {
          visit.signal.throwIfAborted()
          const outcome = await options.savePost({
            clientId: visit.clientId,
            kind: "reference",
            source,
            network: posts.network,
            text,
            ...(link === undefined ? {} : { link }),
            image,
          })
          saved.push({ outcome, link, missing: gaps })
        }
        return { saved, note: UNTRUSTED_PAGE_TEXT_LABEL }
      }),
    release(threadId) {
      const session = sessions.get(threadId)
      if (session === undefined) return
      sessions.delete(threadId)
      if (session.ended === undefined) free(session)
    },
  }
}
