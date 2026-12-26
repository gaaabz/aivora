import { afterEach, describe, expect, it } from "vitest"
import { RequestBroker } from "../../backend/src/providers/request-broker.ts"
import { type BackendServer, startServer } from "../../backend/src/server.ts"
import { SessionOrchestrator } from "../../backend/src/session/orchestrator.ts"
import { StateStore } from "../../backend/src/session/state-store.ts"
import { FakeAdapter, SELECTION } from "../../backend/test/lib/fake-provider.ts"
import { waitFor } from "../../backend/test/lib/scripted-peer.ts"
import { createSessionPrompter } from "../src/session-prompt.ts"

const TOKEN = "launch-token-for-tests-instance"
const ORIGIN = "http://127.0.0.1:5173"

let server: BackendServer | undefined
let orchestrator: SessionOrchestrator | undefined

afterEach(async () => {
  await orchestrator?.close()
  await server?.close()
  orchestrator = undefined
  server = undefined
})

describe("a prompt for a provider instance that is not the default", () => {
  it("runs on that instance, from the desktop to the adapter", async () => {
    const broker = new RequestBroker()
    const main = new FakeAdapter(broker)
    const personal = new FakeAdapter(broker)
    orchestrator = new SessionOrchestrator({
      adapters: { claude: main, claude_personal: personal },
      broker,
      store: new StateStore({ selection: SELECTION }),
      cwd: process.cwd(),
    })
    server = await startServer({ token: TOKEN, allowedOrigins: [ORIGIN], orchestrator })
    const { port } = server
    const prompter = createSessionPrompter({
      baseUrl: () => `http://127.0.0.1:${String(port)}`,
      token: () => TOKEN,
      origin: () => ORIGIN,
    })

    const outcome = await prompter.prompt("hola", [], {
      selection: { ...SELECTION, instanceId: "claude_personal" },
    })

    expect(outcome).toMatchObject({ ok: true, stopReason: "accepted" })
    await waitFor("the personal account", () => personal.calls.length === 1)
    expect(personal.calls).toEqual(["start:hola"])
    expect(main.calls).toEqual([])
    expect(orchestrator.snapshot().runs[0]?.instanceId).toBe("claude_personal")
  })

  it("refuses an instance id that is not one", async () => {
    const prompter = createSessionPrompter({
      baseUrl: () => "http://127.0.0.1:1",
      token: () => TOKEN,
      origin: () => ORIGIN,
    })
    expect(
      await prompter.prompt("hola", [], { selection: { ...SELECTION, instanceId: "../x" } }),
    ).toMatchObject({ ok: false, refusal: { code: "malformed_request" } })
  })
})
