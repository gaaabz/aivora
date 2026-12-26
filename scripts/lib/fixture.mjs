import { join } from "node:path"
import { build } from "esbuild"
import { ROOT } from "./stack.mjs"

/**
 * `apps/web/test/session-fixture.ts` is a TypeScript module and `scripts/` has no build of its own,
 * so it is bundled with the esbuild already in the workspace and imported from a `data:` URL:
 * nothing is written to disk and the harness leaves no artifact behind.
 */

const FIXTURE_ENTRY = join(ROOT, "apps/web/test/session-fixture.ts")

/**
 * @typedef {{ readonly rows: Readonly<Record<string, number>> }} Scenario
 */

/**
 * The first message the user sent, as the fixture words it.
 *
 * @param {readonly { readonly params: { readonly update: { readonly sessionUpdate: string } } }[]} updates
 * @returns {string}
 */
function firstUserMessageOf(updates) {
  for (const notification of updates) {
    const update = notification.params.update
    if (update.sessionUpdate !== "user_message_chunk") continue
    const content = /** @type {{ readonly content: { readonly content?: unknown } }} */ (update)
      .content
    const block = /** @type {{ readonly text?: unknown }} */ (content)
    if (typeof block.text === "string") return block.text
  }
  throw new Error(`the fixture carries no user_message_chunk text: ${FIXTURE_ENTRY}`)
}

/**
 * The first text the fixture's *agent* said, as it words it.
 *
 * @param {readonly { readonly params: { readonly update: { readonly sessionUpdate: string } } }[]} updates
 * @returns {string | undefined}
 */
function firstAssistantMessageOf(updates) {
  for (const notification of updates) {
    const update = notification.params.update
    if (update.sessionUpdate !== "agent_message_chunk") continue
    const block = /** @type {{ readonly content?: { readonly text?: unknown } }} */ (update).content
    if (typeof block?.text === "string") return block.text
  }
  return undefined
}

/**
 * @returns {Promise<{ scenario: Scenario, firstUserMessage: string, firstAssistantMessage: string | undefined }>}
 */
export async function chatScenario() {
  const result = await build({
    entryPoints: [FIXTURE_ENTRY],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    logLevel: "silent",
  })

  const bundled = result.outputFiles?.[0]?.text
  if (bundled === undefined) throw new Error(`esbuild produced no output for ${FIXTURE_ENTRY}`)

  const encoded = Buffer.from(bundled, "utf8").toString("base64")
  const fixture = await import(`data:text/javascript;base64,${encoded}`)

  return {
    scenario: fixture.SCENARIO,
    firstUserMessage: firstUserMessageOf(fixture.SESSION_UPDATES),
    firstAssistantMessage: firstAssistantMessageOf(fixture.SESSION_UPDATES),
  }
}

/**
 * The counts the drawn view must show, derived from the fixture's own `SCENARIO.rows`.
 *
 * A work row is every row that is neither the user's nor the assistant's — the reasoning block, the
 * tool calls, the command, the plan, the notice and the error — which is how the timeline branches.
 *
 * @param {Scenario} scenario
 * @param {string} firstUserMessage
 */
export function expectedChat(scenario, firstUserMessage) {
  const counts = Object.values(scenario.rows)
  const rows = counts.reduce((total, count) => total + count, 0)
  const userRows = scenario.rows["user-message"] ?? 0
  const assistantRows = scenario.rows["assistant-message"] ?? 0
  return {
    rows,
    userRows,
    assistantRows,
    workRows: rows - userRows - assistantRows,
    firstUserMessage,
  }
}
