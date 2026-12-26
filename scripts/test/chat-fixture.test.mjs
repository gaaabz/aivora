import { describe, expect, it } from "vitest"
import { chatScenario, expectedChat } from "../lib/fixture.mjs"

/**
 * The acceptance harness compares the drawn chat against the fixture the renderer draws, so it has
 * to read that fixture and not a number copied beside it. `scripts/` has no TypeScript build, so
 * `../lib/fixture.mjs` bundles the fixture module with esbuild and imports the result.
 *
 * The exact numbers below are written out on purpose: they pin the loader to the committed fixture,
 * because a loader that silently returned an empty scenario would satisfy any comparison that read
 * its expectation from the same call. `apps/web/test/chat-fixture.test.ts` owns the other half —
 * that the fixture's `SCENARIO` counts agree with the rows the reducer derives from it.
 */

const FIRST_USER_MESSAGE = "La ventana tarda 3 s en mostrar el estado del backend. ¿Qué lo bloquea?"

describe("the fixture the acceptance harness compares against", () => {
  it("reads the committed scenario instead of a copy of its numbers", async () => {
    const { scenario, firstUserMessage } = await chatScenario()

    expect(scenario.title).toBe("Arranque en frío de la ventana")
    expect(scenario.rows).toMatchObject({
      "user-message": 2,
      "assistant-message": 3,
      reasoning: 1,
      "tool-call": 2,
      command: 1,
      plan: 1,
      notice: 1,
      error: 1,
    })
    expect(firstUserMessage).toBe(FIRST_USER_MESSAGE)
  })

  it("derives the drawn row counts from those scenario counts", async () => {
    const { scenario, firstUserMessage } = await chatScenario()

    expect(expectedChat(scenario, firstUserMessage)).toEqual({
      rows: 12,
      userRows: 2,
      assistantRows: 3,
      workRows: 7,
      firstUserMessage: FIRST_USER_MESSAGE,
    })
  })

  it("counts every non-message row as a work row", () => {
    const scenario = {
      rows: { "user-message": 1, "assistant-message": 2, "tool-call": 3, error: 4 },
    }

    expect(expectedChat(scenario, "hola")).toEqual({
      rows: 10,
      userRows: 1,
      assistantRows: 2,
      workRows: 7,
      firstUserMessage: "hola",
    })
  })
})
