import { type ChildProcess, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { type Client, mediaPath, type ProviderStatus } from "@aivora/contracts"
import { build } from "vite"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { LotesStore } from "../../backend/src/lotes/lotes-store.ts"
import type { ProviderRegistry } from "../../backend/src/providers/registry.ts"
import { RequestBroker } from "../../backend/src/providers/request-broker.ts"
import { SessionOrchestrator } from "../../backend/src/session/orchestrator.ts"
import { StateStore } from "../../backend/src/session/state-store.ts"
import { FakeAdapter, SELECTION } from "../../backend/test/lib/fake-provider.ts"
import { realPng } from "../../backend/test/lib/png.ts"
import { ADDRESS, launchRemote, type RemoteAivora } from "../../backend/test/lib/remote.ts"
import { waitFor } from "../../backend/test/lib/scripted-peer.ts"

const WEB = fileURLToPath(new URL("..", import.meta.url))
const RUNNER = fileURLToPath(new URL("./fixtures/phone-runner.cjs", import.meta.url))
const RUN_TIMEOUT_MS = 100_000
const STAGES = ["pairing", "chat", "keyboard", "menu", "approval", "chats", "piece", "offline"]
const require = createRequire(import.meta.url)

const CLAUDE: ProviderStatus = {
  id: "claude",
  instanceId: "claude",
  continuationKey: "claude:home:/home/user/.claude",
  displayName: "Claude",
  enabled: true,
  installed: true,
  version: "2.1.300",
  status: "ready",
  auth: "authenticated",
  models: [{ slug: SELECTION.model, name: "Claude Opus 5.5", optionDescriptors: [] }],
  supportedRuntimeModes: ["approval-required", "full-access"],
  reportsContextWindow: true,
  checkedAt: "2026-01-01T00:00:00.000Z",
}
const IMAGE = {
  id: "one",
  type: "image",
  mime: "image/png",
  width: 1080,
  height: 1350,
} as const

const scratch = mkdtempSync(join(tmpdir(), "aivora-phone-"))
let adapter: FakeAdapter
let orchestrator: SessionOrchestrator
let aivora: RemoteAivora
let phone: ChildProcess | undefined
let clientId = ""

function savePiece(dir: string, lotes: LotesStore, client: Client): void {
  const file = join(dir, mediaPath({ ...IMAGE, clientId: client.id }))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, realPng(IMAGE.width, IMAGE.height))
  lotes.apply("agent", {
    kind: "create",
    clientId: client.id,
    threadId: "main",
    pieces: [
      {
        network: "instagram",
        format: "post",
        text: "Una publicación con un texto lo bastante largo para ocupar varias líneas.",
        hashtags: ["#cafeterias", "#desayunosconproductoresperuanos"],
        media: [IMAGE],
      },
    ],
  })
}

beforeAll(async () => {
  const interfaceDir = join(scratch, "web")
  await build({
    configFile: join(WEB, "vite.config.ts"),
    root: WEB,
    cacheDir: join(scratch, "vite"),
    logLevel: "error",
    build: { outDir: interfaceDir, emptyOutDir: true },
  })
  const broker = new RequestBroker()
  adapter = new FakeAdapter(broker)
  orchestrator = new SessionOrchestrator({
    adapters: { claude: adapter },
    broker,
    store: new StateStore({ selection: SELECTION }),
    cwd: process.cwd(),
  })
  aivora = await launchRemote({
    orchestrator,
    interfaceDir,
    surfaces: (dir, clients) => {
      const [client] = clients.save({
        name: "Cafetería de la Plaza Mayor",
        initials: "CP",
        color: "#22C55E",
        brandNotes: "",
      })
      const lotes = new LotesStore({ dir, clients })
      if (client !== undefined) {
        clientId = client.id
        savePiece(dir, lotes, client)
      }
      const providers = { list: async () => [CLAUDE] } as Partial<ProviderRegistry>
      return { lotes, providers: providers as ProviderRegistry }
    },
  })
}, 110_000)

afterAll(async () => {
  phone?.kill("SIGKILL")
  await orchestrator?.close()
  await aivora?.close()
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

async function usePhone(code: string): Promise<Record<string, unknown>> {
  const child = spawn(
    require("electron") as string,
    [...(process.platform === "linux" ? ["--no-sandbox"] : []), RUNNER],
    {
      cwd: scratch,
      env: {
        ...process.env,
        AIVORA_PHONE_USERDATA: join(scratch, "phone"),
        AIVORA_PHONE_ADDRESS: ADDRESS,
        AIVORA_PHONE_PORT: String(aivora.port),
        AIVORA_PHONE_CODE: code,
        AIVORA_PHONE_CLIENT: clientId,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
  phone = child
  let output = ""
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => {
      output += String(chunk)
    })
  }
  const timer = setTimeout(() => child.kill("SIGKILL"), RUN_TIMEOUT_MS)
  await new Promise((resolve) => child.once("close", resolve))
  clearTimeout(timer)
  const line = output.split("\n").find((entry) => entry.startsWith("[report] "))
  if (line === undefined) throw new Error(`the phone reported nothing:\n${output}`)
  return JSON.parse(line.slice("[report] ".length))
}

describe("the interface at 360 px with a finger", () => {
  it(
    "pairs, writes, answers, stops, approves a piece and recovers without leaving the screen",
    async () => {
      const outcome = await aivora.remote.run({
        action: "create_code",
        name: "Teléfono",
        permission: "device",
        clients: [],
      })
      if (!outcome.ok || outcome.code === undefined) throw new Error("no code")
      const visit = usePhone(outcome.code.code)
      const asking = waitFor(
        "the message of the phone",
        () => adapter.calls.length > 0,
        RUN_TIMEOUT_MS,
      ).then(() => adapter.openApproval("ask-1"))
      asking.catch(() => undefined)
      const answers = vi.spyOn(adapter, "respond")
      const { tooltips, card, ...report } = await visit
      expect(report).not.toHaveProperty("failed")
      await asking

      expect(tooltips).toBe(0)
      const hidden = { shown: false, covers: [] }
      const visible = { shown: true, covers: [], pressed: "true", disabled: "false" }
      expect(card).toEqual({
        wide: visible,
        closed: { ...hidden, pressed: "false", disabled: "false" },
        reopened: visible,
        panel: { ...hidden, pressed: "false", disabled: "true" },
        phone: { ...hidden, pressed: null, disabled: null },
      })
      expect(answers).toHaveBeenCalledWith(
        "main",
        "ask-1",
        expect.objectContaining({ decision: "accept" }),
      )
      expect(Object.keys(report)).toEqual(STAGES)
      for (const [stage, seen] of Object.entries(report)) {
        expect(seen, stage).toMatchObject({
          width: 360,
          pageOverflow: 0,
          sideways: [],
          outside: [],
          small: [],
        })
      }
      expect(report.menu).toMatchObject({ menuInside: true })
      for (const stage of ["chat", "keyboard", "menu", "approval"]) {
        expect(report[stage], stage).toMatchObject({ boxInside: true, boxFont: 16 })
      }
      expect(adapter.calls).toContain("interrupt")
    },
    RUN_TIMEOUT_MS + 20_000,
  )
})
