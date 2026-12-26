import { writeFile } from "node:fs/promises"
import { request as httpRequest } from "node:http"
import type { BrowserWindow } from "electron"
import type { BackendHandle } from "./backend.ts"

/**
 * Acceptance evidence for the S7 criteria, collected from inside the running app, plus the S4
 * comparison of the drawn chat against the fixture.
 *
 * This module only runs when `AIVORA_HARNESS_OUT` is set (see `main.ts`), which is what
 * `pnpm check:acceptance` does. It issues real requests over real TCP to the loopback
 * port: the renderer probe uses the browser's own `fetch` through the preload bridge, and
 * the auth matrix is issued from main with `node:http` so the `Origin` header can be set
 * exactly (a browser refuses to forge it).
 *
 * The bearer never leaves this process: it stays in memory, is used for the requests and
 * is never written to the report.
 */

export interface AcceptanceProbeOptions {
  readonly window: BrowserWindow
  readonly backend: BackendHandle
  readonly token: string
  readonly rendererOrigin: string
  readonly reportPath: string
  /**
   * True when this launch runs a session and the probe is the end-to-end one
   * (`AIVORA_HARNESS_MODE=live`): the submit is then awaited until its row is drawn, because that
   * row is the proof the frames reached the view. The launch this flag is off for runs no agent,
   * and its submit is the refusal check instead.
   */
  readonly live?: boolean
  /** True when this launch named an agent in `AIVORA_AGENT_COMMAND`, so a session is running. */
  readonly sessionConfigured?: boolean
  readonly log: (message: string) => void
}

interface ObservedResponse {
  readonly status: number
  readonly body: string
}

interface HealthCase {
  readonly id: string
  readonly description: string
  readonly observed: ObservedResponse
}

const RENDERER_GLOBALS_PROBE = `(() => {
  let requireFs
  try {
    requireFs = "returned:" + typeof require("fs")
  } catch (error) {
    requireFs = "threw:" + String(error && error.name ? error.name : error)
  }
  return {
    typeofRequire: typeof require,
    typeofProcess: typeof process,
    typeofModule: typeof module,
    typeofWindowAivora: typeof window.aivora,
    requireFs,
  }
})()`

const RENDERER_FETCH_PROBE = `(async () => {
  const config = await window.aivora.getBackendConfig()
  const response = await fetch(config.baseUrl + "/healthz", {
    headers: { authorization: "Bearer " + config.token },
  })
  const body = await response.text()
  return { status: response.status, body }
})()`

/**
 * What the window drew, counted from the DOM the renderer actually mounted.
 *
 * The renderer has no Node, so the only way to read it is `executeJavaScript`, the same mechanism
 * the S7 globals probe uses. The markers are authored attributes (`data-chat-row`,
 * `data-chat-work-row`, `data-chat-composer`, `data-chat-picker`, `data-chat-effort`,
 * `data-chat-send`, `data-chat-row-text`, and the rail's `data-chat-sidebar`,
 * `data-chat-sidebar-root`, `data-chat-sidebar-session`, `data-chat-sidebar-new`), not styling, so
 * a class change cannot silently turn this into a zero-row pass. React commits the first mount on
 * its own schedule, which can be after `did-finish-load`, so the probe waits for the first row
 * instead of racing it.
 *
 * The Markdown observations read the rendered markup, not a prop: a message body is Markdown when
 * the prose the renderer mounted sits inside an element carrying the `chat-markdown` class, and the
 * features it counts (`code`, `listItems`, `headings`, `tables`, `tableRows`, `codeTokens`) are
 * elements inside those bodies. What those numbers must be is derived from the fixture, never
 * written here.
 *
 * A code block is read from the frame t3code draws: `data-language` and `data-wrap` on the block,
 * the language the header labels itself with, and the token spans the highlighter filled in after
 * mount — which is why the probe waits for them, as it waits for the first row.
 *
 * The composer is one trigger carrying the model and its effort suffix, so the probe reports that
 * one trigger, the effort control inside it and the level it prints — not a pair of chips. The rail
 * is read the same way: its landmark, the one session with its title and `aria-current`, the
 * disabled new-chat control and the state the root carries.
 */

/**
 * What one submit does, driven from inside the window: the composer's own contract, observed.
 *
 * The field is filled through the native value setter and a bubbling `input` event, which is how a
 * person's keystroke reaches React; Enter is then dispatched as the platform event it is. Nothing
 * here inspects the component's state — the observations are the button's own `disabled`, the note
 * the window drew under the card, and the field's value after the refusal, which is where the text
 * has to still be.
 */
const RENDERER_SEND_PROBE = `(async () => {
  const field = document.querySelector("[data-chat-composer-body] textarea")
  const send = document.querySelector("[data-chat-send]")
  const note = document.querySelector("[data-chat-note]")
  if (field === null || send === null || note === null) {
    return { error: "the composer is not on screen" }
  }
  const reader = (element) => (element.textContent === null ? "" : element.textContent).trim()
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set
  const type = (text) => {
    setter.call(field, text)
    field.dispatchEvent(new Event("input", { bubbles: true }))
  }
  const ready = await new Promise((resolve) => setTimeout(resolve, 50))
  void ready

  const emptyDisabled = send.disabled === true
  type("hola desde el arnés")
  await new Promise((resolve) => setTimeout(resolve, 50))
  const enabledWithText = send.disabled === false

  field.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  )
  const deadline = Date.now() + 15000
  while (reader(note).length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const noteText = reader(note)
  const fieldAfterRefusal = field.value

  // Back to an empty field, so the capture and the rest of the run see the window at rest.
  type("")
  await new Promise((resolve) => setTimeout(resolve, 50))
  return {
    emptyDisabled,
    enabledWithText,
    note: noteText,
    fieldAfterRefusal,
    fieldAfterReset: field.value,
  }
})()`

/** The text the live lane types into the composer: fixed, so the report can say what was sent. */
export const LIVE_PROMPT = "Decime en una frase si el stream llegó a la vista."

/**
 * The same submit, in the lane that runs a session: the end-to-end proof.
 *
 * The composer is driven exactly as a person drives it — the native value setter plus a bubbling
 * `input`, then Enter — and then the probe waits, bounded, for an assistant row whose text was not
 * on screen before. That row can only exist if a frame the session pushed reached the reducer and
 * React committed it, so it is the one observation that closes the loop: prompt → agent → backend
 * stream → main → window → DOM.
 *
 * Nothing here asserts *what* the agent wrote (a model's prose is not a pass condition); it reports
 * what appeared, how long it took, whether the message then closed, and what the source line said
 * on each side of the turn.
 *
 * ## When the view moved, not just that it did
 *
 * A row that only appears once the turn is over proves the loop closed and nothing else: a dead
 * window and a streaming one both end with the same answer on screen. So the probe also samples the
 * DOM every 50ms while it waits, and records the three moments that separate the two:
 *
 * - `firstFrameMs` — the first row of this turn was drawn. Nothing of the turn was on screen before
 *   it, so this is the moment the window stopped being the window of a turn that had not started.
 * - `firstTextMs` — the first *body text* of the turn's own rows was readable: a message on screen,
 *   assistant prose or the reasoning row's trace, which is what a person watches grow.
 * - `settledMs` — the answer closed.
 *
 * `firstTextMs - firstFrameMs` is the measurement this probe exists for: it is the delay between
 * the stream being visible and being *readable*, and a view that only draws a message when it
 * closes puts that delay at the whole turn.
 */
function rendererLiveProbe(): string {
  return `(async () => {
  const reader = (element) => (element.textContent === null ? "" : element.textContent).trim()
  const ROW = "[data-chat-row]"
  const ASSISTANT_BODY = '[data-chat-row="assistant-message"] [data-chat-row-text]'
  const source = () => {
    const node = document.querySelector("[data-chat-source]")
    return node === null ? null : node.getAttribute("data-chat-source")
  }
  const assistantTexts = () => Array.from(document.querySelectorAll(ASSISTANT_BODY)).map(reader)
  const count = (selector) => document.querySelectorAll(selector).length

  const field = document.querySelector("[data-chat-composer-body] textarea")
  const send = document.querySelector("[data-chat-send]")
  const note = document.querySelector("[data-chat-note]")
  if (field === null || send === null) {
    return { error: "the composer is not on screen" }
  }

  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set
  const type = (text) => {
    setter.call(field, text)
    field.dispatchEvent(new Event("input", { bubbles: true }))
  }

  const before = { source: source(), rows: count(ROW), assistantTexts: assistantTexts() }
  const prompt = ${JSON.stringify(LIVE_PROMPT)}
  const started = Date.now()
  type(prompt)
  await new Promise((resolve) => setTimeout(resolve, 50))
  const enabledWithText = send.disabled === false

  field.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  )

  const bound = ${String(LIVE_ROW_BOUND_MS)}

  /** Every body of the turn's own rows that is on screen: the text a reader watches grow. */
  const turnBodies = () =>
    Array.from(document.querySelectorAll(
      '[data-chat-row="assistant-message"] [data-chat-row-text], [data-chat-reasoning-text]',
    )).map(reader)

  /** One reading of what the window holds at this instant. */
  const reading = () => ({
    at: Date.now() - started,
    rows: count(ROW),
    assistantChars: assistantTexts().join("").length,
    // The reasoning row's own trace, only when the panel that holds it is drawn.
    reasoningChars: Array.from(document.querySelectorAll("[data-chat-reasoning-text]")).join("")
      .length,
    tools: count('[data-chat-row="tool-call"]'),
    streaming: count('[data-chat-row-state="streaming"]'),
    note: note === null ? null : reader(note),
  })

  // The four moments this lane is judged on, each null until it happened.
  let firstFrameMs = null
  let firstTextMs = null
  let firstReasoningMs = null
  let streamingSeenMs = null
  let appeared = null
  let settled = null
  let noteDuring = null
  // When each of them happened, in the same clock as every sample above.
  let appearedAt = null
  let settledAt = null
  // Change-gated samples: a 20s turn at 50ms would be 400 identical readings, and the shape that
  // matters is when each of them changed. Bounded so a runaway turn cannot grow the report.
  const samples = []
  let lastKey = ""

  const deadline = Date.now() + bound
  while (Date.now() < deadline) {
    const sample = reading()
    const fresh = assistantTexts().filter(
      (text) => text.length > 0 && !before.assistantTexts.includes(text),
    )
    const key = [
      sample.rows,
      sample.assistantChars,
      sample.reasoningChars,
      sample.tools,
      sample.note,
    ].join("/")
    if (key !== lastKey) {
      lastKey = key
      if (samples.length < 80) samples.push(sample)
    }
    if (firstFrameMs === null && sample.rows > before.rows && source() === "live") {
      firstFrameMs = sample.at
    }
    // Readable text of the turn's own rows: the answer's prose, or the reasoning trace the reader
    // watches fill in. Either one on screen is the payoff this lane measures.
    if (
      firstTextMs === null &&
      ((fresh.length > 0 && source() === "live") || sample.reasoningChars > 0)
    ) {
      firstTextMs = sample.at
    }
    if (firstReasoningMs === null && sample.reasoningChars > 0) firstReasoningMs = sample.at
    if (streamingSeenMs === null && sample.streaming > 0) streamingSeenMs = sample.at
    // The line under the composer, read while the turn runs: it owes the person the fact that the
    // turn is in progress, not silence and not the end it has not reached.
    if (noteDuring === null && sample.note !== null && sample.note.length > 0) {
      noteDuring = { at: sample.at, note: sample.note }
    }
    if (appeared === null && fresh.length > 0 && source() === "live") {
      appeared = fresh[0]
      appearedAt = sample.at
    }

    // The turn's end, as the view draws it: the message stops streaming. A real agent reports that
    // end off-stream (ACP v1), so this row only closes if the session layer's terminal frame reached
    // the reducer — it is the acceptance proof that the stream is one shape for every dialect.
    if (settled === null) {
      const closed = Array.from(
        document.querySelectorAll(
          '[data-chat-row="assistant-message"][data-chat-row-state="complete"]',
        ),
      ).map((row) => {
        const body = row.querySelector("[data-chat-row-text]")
        return body === null ? "" : reader(body)
      })
      settled =
        closed.find((text) => text.length > 0 && !before.assistantTexts.includes(text)) ?? null
      if (settled !== null) settledAt = sample.at
    }
    if (settled !== null) break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const waitedMs = Date.now() - started
  const appearedMs = appearedAt
  const settledMs = settledAt

  const after = {
    source: source(),
    rows: count(ROW),
    assistantTexts: assistantTexts(),
    note: note === null ? null : reader(note),
  }
  // Back to an empty field, so the capture and the rest of the run see the window at rest.
  type("")
  await new Promise((resolve) => setTimeout(resolve, 50))
  return {
    prompt,
    before,
    enabledWithText,
    after,
    appeared,
    appearedMs,
    settled,
    settledMs,
    waitedMs,
    firstFrameMs,
    firstTextMs,
    firstReasoningMs,
    streamingSeenMs,
    noteDuring,
    samples,
    fieldAfterReset: field.value,
  }
})()`
}

/**
 * The M2 primitives sample's route, observed: `#m2` mounts it and unmounts the chat.
 *
 * It is a route and not a control, so the only way to reach it is the URL — which is exactly what
 * makes the sample reproducible. The probe opens it, counts the primitive controls it rendered
 * through the vendored components, and returns the window to the chat.
 */
const RENDERER_M2_PROBE = `(async () => {
  window.location.hash = "#m2"
  const deadline = Date.now() + 5000
  while (document.querySelector("[data-m2-sample]") === null && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const sample = document.querySelector("[data-m2-sample]")
  const observed = {
    sample: sample !== null,
    buttons: sample === null ? 0 : sample.querySelectorAll("button").length,
    inputs: sample === null ? 0 : sample.querySelectorAll("input, textarea, select").length,
    chatGone: document.querySelector("[data-chat-composer]") === null,
  }
  window.location.hash = ""
  await new Promise((resolve) => setTimeout(resolve, 50))
  return observed
})()`
const RENDERER_CHAT_PROBE = `(async () => {
  const ROW = "[data-chat-row]"
  const CODE_TOKEN = ".chat-markdown-codeblock .chat-markdown-shiki code span[style]"
  const count = (selector) => document.querySelectorAll(selector).length
  const deadline = Date.now() + 10000
  while (count(ROW) === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  // The highlighter loads its engine and grammar after the first paint, so the tokens a code block
  // must carry are awaited the same way the first row is.
  const tokenDeadline = Date.now() + 20000
  while (count(CODE_TOKEN) === 0 && Date.now() < tokenDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }

  const firstUser = document.querySelector('[data-chat-row="user-message"]')
  const firstUserBody = firstUser === null ? null : firstUser.querySelector("[data-chat-row-text]")
  const firstAssistant = document.querySelector('[data-chat-row="assistant-message"]')
  const firstAssistantBody =
    firstAssistant === null ? null : firstAssistant.querySelector("[data-chat-row-text]")
  const bodies = Array.from(document.querySelectorAll("[data-chat-row-text]"))
  const markupCount = (selector) =>
    bodies.reduce((total, body) => total + body.querySelectorAll(selector).length, 0)
  const inMarkdown = (body) => body !== null && body.querySelector(".chat-markdown") !== null
  const send = document.querySelector("[data-chat-send]")
  const picker = document.querySelector("[data-chat-picker]")
  const effort = picker === null ? null : picker.querySelector("[data-chat-effort]")
  const sidebar = document.querySelector("[data-chat-sidebar]")
  const sidebarRoot = document.querySelector("[data-chat-sidebar-root]")
  const newChat = document.querySelector("[data-chat-sidebar-new]")
  const sessions = Array.from(document.querySelectorAll("[data-chat-sidebar-session]")).map(
    (row) => ({
      title: (row.textContent === null ? "" : row.textContent).trim(),
      current: row.getAttribute("aria-current"),
    }),
  )

  return {
    rows: count(ROW),
    userRows: count('[data-chat-row="user-message"]'),
    assistantRows: count('[data-chat-row="assistant-message"]'),
    workRows: count("[data-chat-work-row]"),
    composer: count("[data-chat-composer]") > 0,
    triggers: count("[data-chat-picker]"),
    effortControls: picker === null ? null : picker.querySelectorAll("[data-chat-effort]").length,
    effortText: effort === null || effort.textContent === null ? null : effort.textContent.trim(),
    firstUserText: firstUserBody === null ? null : firstUserBody.textContent.trim(),
    // Read from the DOM the renderer mounted: the body is Markdown when its prose sits inside the
    // chat-markdown root the renderer draws, not when a prop says so.
    firstUserMarkdown: inMarkdown(firstUserBody),
    firstAssistantMarkdown: inMarkdown(firstAssistantBody),
    markdownFeatures: {
      code: markupCount("code"),
      listItems: markupCount("li"),
      headings: markupCount("h1, h2, h3, h4, h5, h6"),
      tables: markupCount("table"),
      tableRows: bodies.reduce(
        (total, body) => total + body.querySelectorAll("tbody tr").length,
        0,
      ),
      // One span per token the highlighter produced: the line wrappers carry no style, the tokens
      // carry the theme's colour.
      codeTokens: markupCount(".chat-markdown-codeblock .chat-markdown-shiki code span[style]"),
    },
    codeBlocks: Array.from(
      document.querySelectorAll("[data-chat-row-text] .chat-markdown-codeblock"),
    ).map((block) => {
      const label = block.querySelector(".chat-markdown-codeblock-header span")
      return {
        language: block.getAttribute("data-language"),
        wrap: block.getAttribute("data-wrap"),
        label: label === null || label.textContent === null ? null : label.textContent.trim(),
        tokens: block.querySelectorAll(".chat-markdown-shiki code span[style]").length,
      }
    }),
    sendDisabled: send === null ? null : send.disabled === true,
    sidebars: count("[data-chat-sidebar]"),
    sidebarState: sidebarRoot === null ? null : sidebarRoot.getAttribute("data-state"),
    sidebarSessions: sessions,
    sidebarNewDisabled: newChat === null ? null : newChat.disabled === true,
  }
})()`

/**
 * How long the live lane waits for the row a prompt draws. A ceiling, not a pace: a scripted peer
 * answers in milliseconds and a model in seconds, and neither is judged by the clock — only a row
 * that never appears is.
 */
const LIVE_ROW_BOUND_MS = 120_000

function observe(port: number, headers: Record<string, string>): Promise<ObservedResponse> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: "127.0.0.1", port, path: "/healthz", method: "GET", headers },
      (response) => {
        let body = ""
        response.setEncoding("utf8")
        response.on("data", (chunk: string) => {
          body += chunk
        })
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body }))
      },
    )
    request.on("error", reject)
    request.end()
  })
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function runAcceptanceProbe(options: AcceptanceProbeOptions): Promise<void> {
  const { window, backend, token, rendererOrigin, log } = options
  const report: Record<string, unknown> = {
    mainPid: process.pid,
    backend: { pid: backend.pid, port: backend.port },
    rendererOrigin,
    // Whether this launch named an agent for the backend — the one fact that decides what one
    // submit owes the person: a turn, or the window's own refusal. Read from the same variable main
    // hands the backend, so the report cannot claim a session the backend did not start.
    sessionConfigured: options.sessionConfigured === true,
  }

  try {
    // (a) the renderer has no Node: no require, no process, no fs.
    const renderer = await window.webContents.executeJavaScript(RENDERER_GLOBALS_PROBE, true)
    report.renderer = renderer
    log(
      `renderer typeof require=${String(renderer.typeofRequire)} typeof process=${String(renderer.typeofProcess)} typeof window.aivora=${String(renderer.typeofWindowAivora)} require("fs")=${String(renderer.requireFs)}`,
    )

    // The renderer's own authenticated fetch, through the preload bridge.
    const rendererFetch = await window.webContents.executeJavaScript(RENDERER_FETCH_PROBE, true)
    report.rendererFetch = rendererFetch
    log(
      `renderer fetch GET /healthz (bearer from preload bridge) -> ${String(rendererFetch.status)} ${JSON.stringify(rendererFetch.body)}`,
    )

    // (b) and (c): the auth matrix, issued from main so `Origin` can be forged.
    const valid: HealthCase = {
      id: "valid",
      description: `origin=${rendererOrigin} authorization=Bearer <launch token>`,
      observed: await observe(backend.port, {
        authorization: `Bearer ${token}`,
        origin: rendererOrigin,
      }),
    }
    const noBearer: HealthCase = {
      id: "no-bearer",
      description: `origin=${rendererOrigin} authorization=<none>`,
      observed: await observe(backend.port, { origin: rendererOrigin }),
    }
    const wrongBearer: HealthCase = {
      id: "wrong-bearer",
      description: `origin=${rendererOrigin} authorization=Bearer <wrong token>`,
      observed: await observe(backend.port, {
        authorization: `Bearer ${"0".repeat(token.length)}`,
        origin: rendererOrigin,
      }),
    }
    const missingOrigin: HealthCase = {
      id: "missing-origin",
      description: "origin=<none> authorization=Bearer <launch token>",
      observed: await observe(backend.port, { authorization: `Bearer ${token}` }),
    }
    const foreignOrigin: HealthCase = {
      id: "foreign-origin",
      description: "origin=http://evil.example authorization=Bearer <launch token>",
      observed: await observe(backend.port, {
        authorization: `Bearer ${token}`,
        origin: "http://evil.example",
      }),
    }

    report.health = { valid, noBearer, wrongBearer, missingOrigin, foreignOrigin }
    for (const testCase of [valid, noBearer, wrongBearer, missingOrigin, foreignOrigin]) {
      log(
        `main GET /healthz ${testCase.description} -> ${String(testCase.observed.status)} ${JSON.stringify(testCase.observed.body)}`,
      )
    }

    // What the window drew: counted inside the renderer, compared by `scripts/acceptance.mjs`
    // against the fixture's own `SCENARIO` counts. The lane that runs a session draws the stream
    // instead of the fixture, so its own probe below is what reports; here it would only wait for
    // rows that are not the fixture's.
    if (options.live !== true) {
      const chat = await window.webContents.executeJavaScript(RENDERER_CHAT_PROBE, true)
      report.chat = chat
      log(
        `renderer chat rows=${String(chat.rows)} user=${String(chat.userRows)} assistant=${String(chat.assistantRows)} work=${String(chat.workRows)} composer=${String(chat.composer)} triggers=${String(chat.triggers)} effortControls=${String(chat.effortControls)} effortText=${JSON.stringify(chat.effortText)} sendDisabled=${String(chat.sendDisabled)} firstUserText=${JSON.stringify(chat.firstUserText)} firstUserMarkdown=${String(chat.firstUserMarkdown)} firstAssistantMarkdown=${String(chat.firstAssistantMarkdown)} markdownFeatures=${JSON.stringify(chat.markdownFeatures)} codeBlocks=${JSON.stringify(chat.codeBlocks)}`,
      )
      log(
        `renderer rail sidebars=${String(chat.sidebars)} state=${JSON.stringify(chat.sidebarState)} sessions=${JSON.stringify(chat.sidebarSessions)} newChatDisabled=${String(chat.sidebarNewDisabled)}`,
      )
    }

    if (process.env.AIVORA_SHOT_PATH !== undefined && process.env.AIVORA_SHOT_PATH.length > 0) {
      const image = await window.webContents.capturePage()
      const png = image.toPNG()
      await writeFile(process.env.AIVORA_SHOT_PATH, png)
      const size = image.getSize()
      report.screenshot = {
        path: process.env.AIVORA_SHOT_PATH,
        bytes: png.byteLength,
        width: size.width,
        height: size.height,
      }
      log(
        `captured window ${String(size.width)}x${String(size.height)} (${String(png.byteLength)} bytes) -> ${process.env.AIVORA_SHOT_PATH}`,
      )
    }

    // After the capture: what one submit does, and where the M2 sample lives. Both are driven from
    // inside the window, and both leave it where they found it.
    if (options.live === true) {
      // The lane that runs a session: one prompt, and the row it draws is the proof the frames
      // reached the view. The bound is a ceiling on the wait, never the condition of passing.
      const live = await window.webContents.executeJavaScript(rendererLiveProbe(), true)
      report.live = live
      log(
        `renderer live prompt=${JSON.stringify(live.prompt)} before=${JSON.stringify(live.before)} enabledWithText=${String(live.enabledWithText)} sourceAfter=${JSON.stringify(live.after?.source)} rowsAfter=${String(live.after?.rows)} assistantTextsAfter=${JSON.stringify(live.after?.assistantTexts)} appeared=${JSON.stringify(live.appeared)} appearedMs=${String(live.appearedMs)} settled=${JSON.stringify(live.settled)} waitedMs=${String(live.waitedMs)} note=${JSON.stringify(live.after?.note)} error=${JSON.stringify(live.error)}`,
      )
    } else {
      const compose = await window.webContents.executeJavaScript(RENDERER_SEND_PROBE, true)
      report.compose = compose
      log(
        `renderer compose emptyDisabled=${String(compose.emptyDisabled)} enabledWithText=${String(compose.enabledWithText)} note=${JSON.stringify(compose.note)} fieldAfterRefusal=${JSON.stringify(compose.fieldAfterRefusal)} error=${JSON.stringify(compose.error)}`,
      )
    }

    const m2 = await window.webContents.executeJavaScript(RENDERER_M2_PROBE, true)
    report.m2 = m2
    log(
      `renderer m2 route sample=${String(m2.sample)} buttons=${String(m2.buttons)} inputs=${String(m2.inputs)} chatGone=${String(m2.chatGone)}`,
    )
  } catch (error) {
    report.error = messageOf(error)
    log(`acceptance probe failed: ${messageOf(error)}`)
  }

  await writeFile(options.reportPath, `${JSON.stringify(report, null, 2)}\n`)
  log(`report written to ${options.reportPath}`)
}
