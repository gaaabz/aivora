import { describe, expect, it } from "vitest"
import { reduceTimeline } from "../src/chat/model/reduce"
import type { ChatRow } from "../src/chat/model/rows"
import { SCENARIO, SESSION_UPDATES } from "./session-fixture"

/**
 * The frozen ACP fixture and the row model it derives, proved through the reducer T5 renders.
 *
 * The expected strings are written out here instead of imported from the fixture: a test that
 * reads its expectation from the module under test cannot notice the fixture changing. Each one is
 * the exact concatenation of the chunks the fixture sends, so the assertions below prove the
 * assembly order, not just that some text arrived.
 */

/** `agent_message_chunk` ×3, message `msg-1`. */
const FIRST_ANSWER =
  "Voy a medir el arranque y a revisar el orden de los efectos de `main.tsx` antes de tocar nada."
/**
 * `agent_message_chunk` ×3, message `msg-2`, which now carries the fixture's one fenced block and
 * its one table: the prose, then the effect it describes, then the before/after rows.
 */
const SECOND_ANSWER = [
  "El cuello de botella no es el backend: el renderer monta la tarjeta de salud antes de que llegue la respuesta, y el efecto vuelve a medir en cada montaje.",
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
].join("\n")
/** `agent_message_chunk` ×1, message `msg-3`, in the second turn that fails. */
const THIRD_ANSWER = "Corriendo el build otra vez con el caché caliente."

const READ_OUTPUT = "main.tsx monta App en un createRoot y no espera la respuesta de /healthz."

/** `terminal_output_chunk` ×2, in order. */
const BUILD_OUTPUT =
  "vite v7.0.0 building for production...\ntransformed 214 modules.\ndist/assets/index-C3K9x1.js  181.42 kB\ndone in 1.84s\n"

const README_PATH = "/work/aivora/README.md"

const rowsByKind = <K extends ChatRow["kind"]>(
  rows: readonly ChatRow[],
  kind: K,
): Extract<ChatRow, { kind: K }>[] =>
  rows.filter((row): row is Extract<ChatRow, { kind: K }> => row.kind === kind)

function countBy(values: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1
  return counts
}

describe("the frozen ACP fixture", () => {
  it("coalesces the chunks of one assistant message into a single complete entry", () => {
    const messages = rowsByKind(reduceTimeline(SESSION_UPDATES), "assistant-message")

    expect(messages.map((row) => row.text)).toEqual([FIRST_ANSWER, SECOND_ANSWER, THIRD_ANSWER])
    expect(messages.map((row) => row.state)).toEqual(["complete", "complete", "complete"])
  })

  it("lands a tool call update on the entry its start created", () => {
    const tools = rowsByKind(reduceTimeline(SESSION_UPDATES), "tool-call")

    expect(tools.map((row) => row.toolCallId)).toEqual(["tool-read-main", "tool-edit-readme"])
    expect(tools[0]).toMatchObject({ title: "Leer apps/web/src/main.tsx", state: "completed" })
    expect(tools[0]?.output).toBe(READ_OUTPUT)
    expect(tools[1]).toMatchObject({
      title: "Editar README.md",
      state: "completed",
      output: null,
      fileChange: { path: README_PATH, additions: 3, deletions: 1 },
    })
  })

  it("derives deeply equal rows from two runs over the same fixture", () => {
    const first = reduceTimeline(SESSION_UPDATES)

    expect(first.length, "an empty derivation would make this comparison vacuous").toBeGreaterThan(
      0,
    )
    expect(first).toEqual(reduceTimeline(SESSION_UPDATES))
  })

  it("yields every row kind the scenario claims, with the counts it asserts", () => {
    const rows = reduceTimeline(SESSION_UPDATES)

    expect(
      rows.map((row) => row.kind),
      "the timeline keeps the order the agent sent",
    ).toEqual([
      "user-message",
      "reasoning",
      "assistant-message",
      "tool-call",
      "command",
      "plan",
      "tool-call",
      "assistant-message",
      "notice",
      "user-message",
      "assistant-message",
      "error",
    ])
    expect(countBy(rows.map((row) => row.kind))).toEqual(SCENARIO.rows)
    expect(
      countBy(SESSION_UPDATES.map((notification) => notification.params.update.sessionUpdate)),
    ).toEqual(SCENARIO.notifications)
    // What the acceptance harness must find as `<code>` in the drawn message bodies: the one span
    // `msg-1` carries, written out here so a broken derivation in the fixture cannot agree with
    // itself, plus the `<code>` of the fenced block `msg-2` carries.
    expect(SCENARIO.markdown.inlineCodeSpans).toBe(1)
  })

  it("derives the one fenced block and the one table the acceptance looks for", () => {
    // Written out, like every other expectation here: the fixture's derivation is asserted against
    // the text it is supposed to describe, not against itself.
    expect(SCENARIO.markdown.codeBlocks).toEqual([{ language: "tsx", lines: 7 }])
    expect(SCENARIO.markdown.codeElements).toBe(SCENARIO.markdown.inlineCodeSpans + 1)
    expect(SCENARIO.markdown.codeLines).toBe(7)
    expect(SCENARIO.markdown.tables).toBe(1)
    expect(SCENARIO.markdown.tableRows).toBe(2)

    const drawn = rowsByKind(reduceTimeline(SESSION_UPDATES), "assistant-message")
    const withTable = drawn.filter((row) => row.text.includes("| Antes | Después |"))
    expect(withTable.length).toBe(SCENARIO.markdown.tables)
    expect(withTable[0]?.text.match(/^\| .* \|$/gm)?.length).toBe(SCENARIO.markdown.tableRows + 2)
  })

  it("ignores an unknown session update and still derives the rest of the session", () => {
    const withoutUnsupported = SESSION_UPDATES.filter(
      (notification) => notification.params.update.sessionUpdate !== "timeline_update",
    )

    expect(withoutUnsupported.length).toBe(SESSION_UPDATES.length - 1)
    expect(() => reduceTimeline(SESSION_UPDATES)).not.toThrow()
    expect(reduceTimeline(SESSION_UPDATES).length).toBeGreaterThan(0)
    expect(reduceTimeline(SESSION_UPDATES)).toEqual(reduceTimeline(withoutUnsupported))
  })

  it("keeps the command entry's output and exit code", () => {
    const commands = rowsByKind(reduceTimeline(SESSION_UPDATES), "command")

    expect(commands).toHaveLength(1)
    expect(commands[0]).toMatchObject({
      command: "pnpm --filter @aivora/web build",
      cwd: "/work/aivora",
      exitCode: 0,
      signal: null,
      state: "completed",
    })
    expect(commands[0]?.output).toBe(BUILD_OUTPUT)
  })

  it("replaces the plan entry with the entries of the latest plan update", () => {
    const plans = rowsByKind(reduceTimeline(SESSION_UPDATES), "plan")

    expect(plans).toHaveLength(1)
    expect(plans[0]?.entries.map((entry) => `${entry.content} · ${entry.status}`)).toEqual([
      "Medir el arranque del renderer · completed",
      "Revisar el orden de los efectos en main.tsx · completed",
      "Anotar el hallazgo en el README · in_progress",
    ])
  })
})
