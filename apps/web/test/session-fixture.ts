import {
  type IncomingSessionUpdate,
  isKnownSessionUpdate,
  type SessionUpdateNotification,
  type UnsupportedSessionUpdate,
} from "../src/chat/acp"

/**
 * The frozen ACP session M3 draws. A real `session/update` stream, committed as data: no agent
 * process, no host, no network, no timers, no randomness — the same array every run, so the view
 * and its tests are reproducible. M4 replaces the source of these notifications, not the reducer
 * that turns them into rows.
 *
 * Shapes are documented member by member in `../acp.ts`. One choice is worth repeating here: the
 * stream mixes ACP v1 and v2-draft notifications (`tool_call` starts in v1, `terminal_update`,
 * `plan_update` and the idle transition in v2), exactly the mix t3code's compat layer decodes,
 * because that is what a pinned-v1 agent and a v2 agent each put on the wire.
 */

export const SESSION_ID = "aivora-m3-fixture"

/**
 * ACP encodes terminal bytes as base64; this keeps the fixture's output readable and exact. The
 * output below is ASCII on purpose: for ASCII, `btoa` is the UTF-8 encoding the wire carries (it
 * would not be for an accent), so no encoder dependency and no lossy decode is needed.
 */
const terminalBytes = (text: string): string => btoa(text)

function notify(update: IncomingSessionUpdate): SessionUpdateNotification {
  return { jsonrpc: "2.0", method: "session/update", params: { sessionId: SESSION_ID, update } }
}

/**
 * An update type this milestone does not know. ACP's catch-all says a client that does not
 * understand an update type should ignore it; the fixture carries one so the reducer proves it,
 * and it is built in two steps because `entries` belongs to no modelled variant — which is the
 * case being exercised.
 */
const unsupportedUpdatePayload = { sessionUpdate: "timeline_update", entries: [] as const }
const unsupportedUpdate: UnsupportedSessionUpdate = unsupportedUpdatePayload

const README_PATH = "/work/aivora/README.md"
const MAIN_PATH = "/work/aivora/apps/web/src/main.tsx"
const REPO_PATH = "/work/aivora"

const README_PATCH = [
  "diff --git a/README.md b/README.md",
  "index 4a1c2f3..9b2e7d1 100644",
  "--- a/README.md",
  "+++ b/README.md",
  "@@ -12,7 +12,9 @@",
  " ## Estado",
  " ",
  " - M1: una ventana, un backend en loopback y un bearer nuevo por arranque.",
  "- M2: los primitivos de `components/ui`, copiados byte a byte.",
  "+- M2: los primitivos de `components/ui`, copiados byte a byte y sujetos a Biome.",
  "+- M3: la vista de chat se dibuja desde un fixture ACP congelado, sin agente ni host.",
  "+- El arranque en frio no bloquea el primer pintado: `/healthz` se consulta despues del montaje.",
  " ",
  " ## Como correr",
].join("\n")

export const SESSION_UPDATES: readonly SessionUpdateNotification[] = [
  notify({
    sessionUpdate: "user_message_chunk",
    messageId: "user-1",
    content: {
      type: "text",
      text: "La ventana tarda 3 s en mostrar el estado del backend. ¿Qué lo bloquea?",
    },
  }),
  notify({ sessionUpdate: "state_update", state: "running" }),

  notify({
    sessionUpdate: "agent_thought_chunk",
    messageId: "thought-1",
    content: {
      type: "text",
      text: "El reporte es de la ventana, no del backend: hay que ver qué corre antes del primer pintado y en qué orden.",
    },
  }),
  notify({
    sessionUpdate: "agent_thought",
    messageId: "thought-1",
    content: [
      {
        type: "text",
        text: "El reporte es de la ventana, no del backend: hay que ver qué corre antes del primer pintado y en qué orden.",
      },
    ],
  }),

  notify({
    sessionUpdate: "agent_message_chunk",
    messageId: "msg-1",
    content: { type: "text", text: "Voy a medir el arranque" },
  }),
  notify({
    sessionUpdate: "agent_message_chunk",
    messageId: "msg-1",
    content: { type: "text", text: " y a revisar el orden de los efectos de `main.tsx`" },
  }),
  notify({
    sessionUpdate: "agent_message_chunk",
    messageId: "msg-1",
    content: { type: "text", text: " antes de tocar nada." },
  }),

  notify({
    sessionUpdate: "tool_call",
    toolCallId: "tool-read-main",
    title: "Leer apps/web/src/main.tsx",
    kind: "read",
    status: "pending",
    locations: [{ path: MAIN_PATH }],
  }),
  notify({
    sessionUpdate: "tool_call_update",
    toolCallId: "tool-read-main",
    status: "in_progress",
  }),
  notify({
    sessionUpdate: "tool_call_update",
    toolCallId: "tool-read-main",
    status: "completed",
    content: [
      {
        type: "content",
        content: {
          type: "text",
          text: "main.tsx monta App en un createRoot y no espera la respuesta de /healthz.",
        },
      },
    ],
  }),

  notify({
    sessionUpdate: "terminal_update",
    terminalId: "term-build",
    command: "pnpm --filter @aivora/web build",
    cwd: REPO_PATH,
  }),
  notify({
    sessionUpdate: "terminal_output_chunk",
    terminalId: "term-build",
    data: terminalBytes("vite v7.0.0 building for production...\n"),
  }),
  notify({
    sessionUpdate: "terminal_output_chunk",
    terminalId: "term-build",
    data: terminalBytes(
      "transformed 214 modules.\ndist/assets/index-C3K9x1.js  181.42 kB\ndone in 1.84s\n",
    ),
  }),
  notify({
    sessionUpdate: "terminal_update",
    terminalId: "term-build",
    command: "pnpm --filter @aivora/web build",
    cwd: REPO_PATH,
    exitStatus: { exitCode: 0, signal: null },
  }),

  notify({
    sessionUpdate: "plan_update",
    plan: {
      type: "items",
      planId: "plan-cold-start",
      entries: [
        { content: "Medir el arranque del renderer", priority: "high", status: "in_progress" },
        {
          content: "Revisar el orden de los efectos en main.tsx",
          priority: "medium",
          status: "pending",
        },
        { content: "Anotar el hallazgo en el README", priority: "low", status: "pending" },
      ],
    },
  }),

  notify({
    sessionUpdate: "tool_call",
    toolCallId: "tool-edit-readme",
    title: "Editar README.md",
    kind: "edit",
    status: "pending",
    locations: [{ path: README_PATH }],
  }),
  notify({
    sessionUpdate: "tool_call_update",
    toolCallId: "tool-edit-readme",
    status: "completed",
    content: [
      {
        type: "diff",
        changes: [{ operation: "modify", path: README_PATH, fileType: "text" }],
        patch: { format: "git_patch", text: README_PATCH },
      },
    ],
  }),
  notify({
    sessionUpdate: "plan_update",
    plan: {
      type: "items",
      planId: "plan-cold-start",
      entries: [
        { content: "Medir el arranque del renderer", priority: "high", status: "completed" },
        {
          content: "Revisar el orden de los efectos en main.tsx",
          priority: "medium",
          status: "completed",
        },
        { content: "Anotar el hallazgo en el README", priority: "low", status: "in_progress" },
      ],
    },
  }),

  notify({
    sessionUpdate: "agent_message_chunk",
    messageId: "msg-2",
    content: { type: "text", text: "El cuello de botella no es el backend:" },
  }),
  notify({
    sessionUpdate: "agent_message_chunk",
    messageId: "msg-2",
    content: {
      type: "text",
      text: " el renderer monta la tarjeta de salud antes de que llegue la respuesta,",
    },
  }),
  notify({
    sessionUpdate: "agent_message_chunk",
    messageId: "msg-2",
    content: {
      type: "text",
      text: [
        " y el efecto vuelve a medir en cada montaje.",
        "",
        "Así queda el efecto, con la consulta fuera del primer pintado:",
        "",
        "```tsx",
        "export function useSalud(consultarSalud: () => Promise<Estado>) {",
        '  const [estado, setEstado] = useState<Estado>("cargando")',
        "",
        "  useEffect(() => {",
        "    void consultarSalud().then(setEstado)",
        "  }, [consultarSalud])",
        "",
        "  return estado",
        "}",
        "```",
        "",
        "| Antes | Después |",
        "| --- | --- |",
        "| La tarjeta consulta al montarse | La consulta espera al primer pintado |",
        "| El efecto vuelve a medir en cada montaje | El efecto mide una vez por montaje |",
        "",
      ].join("\n"),
    },
  }),

  notify({
    sessionUpdate: "notice",
    severity: "warning",
    title: "CodeGraph: índice parcial",
    description:
      "El índice no cubre apps/web/src/chat, así que las consultas de estructura pueden quedar incompletas.",
  }),

  notify(unsupportedUpdate),

  notify({ sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" }),

  notify({
    sessionUpdate: "user_message_chunk",
    messageId: "user-2",
    content: {
      type: "text",
      text: "Probá otra vez con el caché caliente y decime si baja de 1 s.",
    },
  }),
  notify({ sessionUpdate: "state_update", state: "running" }),
  notify({
    sessionUpdate: "agent_message_chunk",
    messageId: "msg-3",
    content: { type: "text", text: "Corriendo el build otra vez con el caché caliente." },
  }),

  notify({
    sessionUpdate: "state_update",
    state: "idle",
    error: {
      code: -32000,
      message: "El agente cerró la conexión durante el segundo build (ECONNRESET).",
    },
  }),
]

/**
 * What the fixture's own message text says the drawn bodies must contain, derived from the data and
 * never typed beside it in the harness.
 *
 * The acceptance harness counts these elements inside the bodies the window drew, and every number it
 * compares against is one of these: the inline code spans (one `<code>` each), the fenced blocks
 * (one `<code>` inside a `pre` each, plus the language its frame labels itself with, plus the number
 * of non-blank lines the highlighter must give a token to), and the GFM table with the body rows it
 * declares. When this text changes, the expectations change with it.
 *
 * Only the updates the timeline renders as Markdown bodies are read — a user turn and an agent's
 * answer — because that is where the renderer runs; a reasoning block draws as plain text.
 */
function bodyTexts(updates: readonly SessionUpdateNotification[]): string[] {
  const texts: string[] = []
  for (const { params } of updates) {
    const { update } = params
    if (!isKnownSessionUpdate(update)) continue
    switch (update.sessionUpdate) {
      case "user_message_chunk":
      case "agent_message_chunk":
        texts.push(update.content.text)
        break
      default:
        // Every other update draws as a row, not as a Markdown body.
        break
    }
  }
  return texts
}

/** The inline code the fixture's message text carries, outside its fenced blocks. */
function inlineCodeSpans(updates: readonly SessionUpdateNotification[]): number {
  let spans = 0
  for (const text of bodyTexts(updates)) spans += text.match(/`[^`\n]+`/g)?.length ?? 0
  return spans
}

/** A fenced block: the language its info string names, and its non-blank lines. */
interface FencedBlock {
  readonly language: string
  readonly lines: number
}

function fencedBlocks(updates: readonly SessionUpdateNotification[]): FencedBlock[] {
  const blocks: FencedBlock[] = []
  for (const text of bodyTexts(updates)) {
    const source = text.split("\n")
    for (let index = 0; index < source.length; index += 1) {
      const opener = /^\s*```\s*([\w+#.-]*)/.exec(source[index] ?? "")
      if (opener === null) continue
      // No info string is the `text` fence `extractFenceLanguage` also falls back to.
      const language = (opener[1] ?? "") === "" ? "text" : (opener[1] as string)
      let lines = 0
      index += 1
      while (index < source.length && !/^\s*```/.test(source[index] ?? "")) {
        if ((source[index] ?? "").trim().length > 0) lines += 1
        index += 1
      }
      blocks.push({ language, lines })
    }
  }
  return blocks
}

/**
 * The GFM tables, and the body rows each declares.
 *
 * A table is its header row, the delimiter row under it, then the body rows: the drawn `<tbody>`
 * holds one `<tr>` per line after the delimiter.
 */
function tables(updates: readonly SessionUpdateNotification[]): {
  readonly count: number
  readonly rows: number
} {
  let count = 0
  let rows = 0
  for (const text of bodyTexts(updates)) {
    const lines = text.split("\n")
    for (let index = 0; index < lines.length; index += 1) {
      const isRow = (line: string | undefined) =>
        (line ?? "").trim().startsWith("|") && (line ?? "").trim().endsWith("|")
      const delimiter = lines[index + 1] ?? ""
      if (!isRow(lines[index]) || !/^\s*\|[-:\s|]+\|\s*$/.test(delimiter)) continue
      count += 1
      index += 2
      while (isRow(lines[index])) {
        rows += 1
        index += 1
      }
    }
  }
  return { count, rows }
}

const INLINE_CODE_SPANS = inlineCodeSpans(SESSION_UPDATES)
const FENCED_BLOCKS = fencedBlocks(SESSION_UPDATES)
const TABLES = tables(SESSION_UPDATES)

/**
 * What this fixture is meant to show, in the terms T6 compares against the drawn view: one
 * investigation turn with its reasoning, its messages, its tool calls, its command, its plan and
 * a notice, then a second turn that fails and leaves an error. The two count maps are asserted by
 * `apps/web/test/chat-fixture.test.ts`, so this description cannot drift from the data.
 */
export const SCENARIO = {
  title: "Arranque en frío de la ventana",
  summary:
    "Un turno que investiga por qué la ventana tarda en mostrar el estado del backend — razonamiento, " +
    "lectura de un archivo, un build con su salida y su exit code, un plan de tres pasos, un cambio " +
    "en el README y un aviso del índice — y un segundo turno que falla y deja un error.",
  notifications: {
    user_message_chunk: 2,
    state_update: 4,
    agent_thought_chunk: 1,
    agent_thought: 1,
    agent_message_chunk: 7,
    tool_call: 2,
    tool_call_update: 3,
    terminal_update: 2,
    terminal_output_chunk: 2,
    plan_update: 2,
    notice: 1,
    timeline_update: 1,
  },
  rows: {
    "user-message": 2,
    "assistant-message": 3,
    reasoning: 1,
    "tool-call": 2,
    command: 1,
    plan: 1,
    notice: 1,
    error: 1,
  },
  /** What the drawn message bodies must contain once Markdown renders them, from this data. */
  markdown: {
    inlineCodeSpans: INLINE_CODE_SPANS,
    /** Each fenced block draws one `<code>` of its own, beside the inline spans above. */
    codeElements: INLINE_CODE_SPANS + FENCED_BLOCKS.length,
    codeBlocks: FENCED_BLOCKS,
    /** The non-blank lines of every fenced block: the token spans the highlighter must produce. */
    codeLines: FENCED_BLOCKS.reduce((total, block) => total + block.lines, 0),
    tables: TABLES.count,
    tableRows: TABLES.rows,
  },
} as const
