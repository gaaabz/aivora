import { afterEach, describe, expect, it } from "vitest"
import { RequestBroker } from "../../backend/src/providers/request-broker.ts"
import { type BackendServer, startServer } from "../../backend/src/server.ts"
import { SessionOrchestrator } from "../../backend/src/session/orchestrator.ts"
import { StateStore } from "../../backend/src/session/state-store.ts"
import { SessionThreads } from "../../backend/src/session/threads.ts"
import { FakeAdapter, SELECTION } from "../../backend/test/lib/fake-provider.ts"
import { waitFor } from "../../backend/test/lib/scripted-peer.ts"
import { createSessionFollower, type SessionFollowFrame } from "../src/session-follow.ts"
import { createSessionPrompter } from "../src/session-prompt.ts"

const TOKEN = "launch-token-for-tests-threads"
const ORIGIN = "http://127.0.0.1:5173"

let server: BackendServer | undefined
let threads: SessionThreads | undefined

afterEach(async () => {
  await threads?.close()
  await server?.close()
  threads = undefined
  server = undefined
})

describe("a conversation of its own", () => {
  it("runs apart from the main one, from the desktop to the adapter and back", async () => {
    const broker = new RequestBroker()
    const adapters = new Map<string, FakeAdapter>()
    threads = new SessionThreads({
      create: (threadId, _dir, onChange) => {
        const adapter = new FakeAdapter(broker, { thread: threadId })
        adapters.set(threadId, adapter)
        return new SessionOrchestrator({
          adapters: { claude: adapter },
          broker,
          store: new StateStore({ selection: SELECTION }),
          cwd: process.cwd(),
          threadId,
          onChange,
        })
      },
    })
    server = await startServer({
      token: TOKEN,
      allowedOrigins: [ORIGIN],
      orchestrator: threads,
    })
    const { port } = server
    const options = {
      baseUrl: () => `http://127.0.0.1:${String(port)}`,
      token: () => TOKEN,
      origin: () => ORIGIN,
    }
    const prompter = createSessionPrompter(options)
    const frames: SessionFollowFrame[] = []
    const subscription = createSessionFollower(options).subscribe(
      (frame) => frames.push(frame),
      "new-1",
    )
    expect(await subscription.established).toEqual({ ok: true })

    await prompter.prompt("principal")
    await prompter.prompt("aparte", [], { threadId: "new-1" })
    const listed = () =>
      frames
        .flatMap((frame) => (frame.type === "threads" ? [frame.threads] : []))
        .at(-1)
        ?.map((thread) => thread.title)
        .sort()
    await waitFor("both conversations in the list", () => listed()?.length === 2)
    expect(listed()).toEqual(["aparte", "principal"])
    expect(adapters.get("main")?.calls).toEqual(["start:principal"])
    expect(adapters.get("new-1")?.calls).toEqual(["start:aparte"])
    const events = JSON.stringify(frames.filter((frame) => frame.type === "provider-event"))
    expect(events).toContain("aparte")
    expect(events).not.toContain("principal")

    expect(await prompter.interrupt("new-1")).toMatchObject({ ok: true })
    await waitFor(
      "the interrupt",
      () => adapters.get("new-1")?.calls.includes("interrupt") === true,
    )
    expect(adapters.get("main")?.calls).toEqual(["start:principal"])
    expect(await prompter.interrupt("../x")).toMatchObject({
      refusal: { code: "malformed_request" },
    })
    subscription.stop()
  })
})
