import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import {
  type BackendMessage,
  MAIN_THREAD_ID,
  type ModelSelection,
  type UserInputAnswers,
  type UserQuestion,
} from "@aivora/contracts"
import { createAgentTools } from "./agent-tools/agent-tools.ts"
import { createAuditLog } from "./audit-log.ts"
import { BrandStore } from "./brand/brand-store.ts"
import { brandPalette, brandSummary } from "./brand/brand-style.ts"
import { saveBrandPost } from "./brand/routes.ts"
import { createBrowserChannel, createIpcBrowserPort } from "./browser-channel.ts"
import { BrowserLease } from "./browsing/browser-lease.ts"
import { createBrowsing } from "./browsing/browsing.ts"
import { ClientFolders } from "./client-folder/client-folders.ts"
import { ClientsStore } from "./clients/clients-store.ts"
import { bundledFont, createDesignRenderer } from "./designs/design-renderer.ts"
import { createDesignStudio, type DesignStudio } from "./designs/design-studio.ts"
import { ALLOWED_ORIGINS_ENV, BACKEND_TOKEN_ENV, readBackendEnv } from "./env.ts"
import { sendBootFailure } from "./failure.ts"
import { createCodexImageSource } from "./images/codex-image.ts"
import { createImageFitter } from "./images/image-fitter.ts"
import { createImageStudio } from "./images/image-studio.ts"
import { LibraryStore } from "./library/library-store.ts"
import { createMediaConverter } from "./library/media-converter.ts"
import { LotesStore } from "./lotes/lotes-store.ts"
import { createMemories } from "./memory/client-memory.ts"
import { LessonApprovals } from "./memory/lesson-approvals.ts"
import { createMemoryService, type MemoryService } from "./memory/memory-service.ts"
import { createMentions } from "./mentions/mentions.ts"
import { createProviderCommands } from "./mentions/provider-commands.ts"
import { installParentDeathWatchdog } from "./parent-watchdog.ts"
import {
  createManagedPrograms,
  createProviderSetup,
  type ProviderSetupService,
} from "./provider-setup/provider-setup.ts"
import { PROVIDER_MANIFEST } from "./providers/catalog.ts"
import { createModelManifestSource } from "./providers/model-manifest.ts"
import { createProviderRegistry } from "./providers/registry.ts"
import { RequestBroker } from "./providers/request-broker.ts"
import { registryOptionsFromEnv } from "./providers/routes.ts"
import { createProviderSettingsStore } from "./providers/settings-store.ts"
import { createClaudePublisher } from "./publications/claude-publisher.ts"
import { Publisher } from "./publications/publisher.ts"
import { RemoteAccess } from "./remote/remote-access.ts"
import { createTailscale } from "./remote/tailscale.ts"
import { Routines } from "./routines/routines.ts"
import { type BackendServer, startServer } from "./server.ts"
import { createSessionAdapterManager } from "./session/instance-adapters.ts"
import { SessionOrchestrator } from "./session/orchestrator.ts"
import { StateStore } from "./session/state-store.ts"
import { SessionThreads } from "./session/threads.ts"
import { TasksStore } from "./tasks/tasks-store.ts"
import { createDictation } from "./videos/dictation.ts"
import { createHyperframesRenderer } from "./videos/hyperframes.ts"
import { createVideoStudio, type VideoStudio } from "./videos/video-studio.ts"
import { createVideoSuite } from "./videos/video-suite.ts"

/**
 * Backend process entry point. Started by Electron main with
 * `child_process.fork(..., { execPath: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } })`,
 * so this file runs under Node, not as a second Electron app.
 *
 * It dies with main through two independent nets: the fork IPC `disconnect` event and the
 * ppid watchdog in `parent-watchdog.ts`. The listeners for both are registered before the
 * awaited server start, so a main that dies during boot still takes this process down
 * instead of leaving an orphan that holds a live loopback server and the launch bearer.
 *
 * Silence on an open channel is deliberately not one of them: the OS closes that channel
 * when main dies, so a channel that is merely quiet means a live main whose event loop is
 * busy (a synchronous dialog, a long synchronous task), and a liveness deadline there would
 * end a live session's backend.
 */

const INTERFACE_DIR = ["web/", "../../web/dist/"]
  .map((folder) => fileURLToPath(new URL(folder, import.meta.url)))
  .find(existsSync)

const SHUTDOWN_TIMEOUT_MS = 8_000
const CHILD_POLL_MS = 25

async function childrenGone(): Promise<void> {
  while (process.getActiveResourcesInfo().includes("ProcessWrap")) {
    await new Promise((resolve) => setTimeout(resolve, CHILD_POLL_MS))
  }
}

/**
 * Announces readiness over the fork IPC channel.
 *
 * The callback reports a channel that closed between the boot check and this write:
 * that is still a main that died during boot, so it routes to shutdown instead of an
 * unhandled EPIPE that would terminate the process without closing the server.
 */
function announceReady(port: number, onUnreachable: () => void): void {
  const send = process.send?.bind(process)
  if (send === undefined) return
  const message: BackendMessage = { type: "ready", port }
  send(message, (error) => {
    if (error !== null) onUnreachable()
  })
}

async function main(): Promise<void> {
  let server: BackendServer | undefined
  let threads: SessionThreads | undefined
  let publications: Publisher | undefined
  let videos: VideoStudio | undefined
  let designs: DesignStudio | undefined
  let library: LibraryStore | undefined
  let folders: ClientFolders | undefined
  let memory: MemoryService | undefined
  let providerSetup: ProviderSetupService | undefined
  let routines: Routines | undefined
  let remote: RemoteAccess | undefined
  let closing = false

  const shutdown = (reason: string): void => {
    if (closing) return
    closing = true
    routines?.close()
    // The bearer is never logged; the reason names the trigger only.
    process.stderr.write(`aivora-backend: shutting down (${reason})\n`)
    if (server === undefined && threads === undefined) {
      process.exit(0)
      return
    }
    const remoteClosed = remote?.close().catch(() => undefined)
    void (async () => {
      await Promise.allSettled([publications?.close(), threads?.close()])
      await Promise.allSettled([
        videos?.close(),
        designs?.close(),
        library?.close(),
        folders?.close(),
        memory?.close(),
        providerSetup?.close(),
      ])
      await server?.close().catch(() => undefined)
      await remoteClosed
      await childrenGone()
    })().finally(() => process.exit(0))
    const guard = setTimeout(() => process.exit(0), SHUTDOWN_TIMEOUT_MS)
    guard.unref()
  }

  // Arm every net first: a parent death during boot must be observed even though the
  // server is not up yet and the `disconnect` event would otherwise have no listener.
  process.on("disconnect", () => shutdown("ipc-disconnect"))
  process.on("SIGTERM", () => shutdown("sigterm"))
  process.on("SIGINT", () => shutdown("sigint"))
  installParentDeathWatchdog({ onDead: () => shutdown("parent-gone") })

  delete process.env.ELECTRON_RUN_AS_NODE
  const env = readBackendEnv(process.env)
  delete process.env[BACKEND_TOKEN_ENV]
  delete process.env[ALLOWED_ORIGINS_ENV]
  const audit = createAuditLog()
  const dataDir = process.env.AIVORA_DATA_DIR
  const sessionDir = dataDir === undefined || dataDir === "" ? {} : { dir: dataDir }
  const selection: ModelSelection = {
    provider: "claude",
    model: PROVIDER_MANIFEST.claude.defaultModel,
    options: [],
  }
  const store = new StateStore({ selection, ...sessionDir })
  const broker = new RequestBroker()
  const registryOptions = registryOptionsFromEnv(env.providers ?? {})
  const programs = createManagedPrograms(sessionDir.dir)
  const providerSettings = createProviderSettingsStore({
    ...sessionDir,
    locate: programs.locate,
    defaults: registryOptions,
  })
  const folderChanged = (clientId: string) => folders?.changed(clientId)
  const clients = new ClientsStore({
    ...sessionDir,
    documents: process.env.AIVORA_DOCUMENTS_DIR || undefined,
    onSaved: (client, isNew, hasOwnFolder) => {
      if (isNew && client.folder !== undefined) folders?.accept(client, !hasOwnFolder)
      else folderChanged(client.id)
    },
  })
  const lotes = new LotesStore({
    ...sessionDir,
    clients,
    isRecreation: (clientId, id) => library?.isRecreation(clientId, id) === true,
    onChange: folderChanged,
  })
  const brand = new BrandStore({ ...sessionDir, clients })
  const suite = createVideoSuite(sessionDir)
  const converter = createMediaConverter({
    tools: suite.ffmpegTools,
    supported: suite.status().ffmpeg.supported,
  })
  const fit = createImageFitter(createIpcBrowserPort())
  library = new LibraryStore({
    ...sessionDir,
    clients,
    lotes,
    converter,
    inBrand: (clientId, id) => brand.uses(clientId, id),
    fit,
    onChange: folderChanged,
  })
  if (sessionDir.dir !== undefined) {
    folders = new ClientFolders({ dir: sessionDir.dir, clients, lotes, library })
  }
  const tasks = new TasksStore({ ...sessionDir, clients })
  const channel = createBrowserChannel({ port: createIpcBrowserPort(), audit })
  const lease = new BrowserLease()
  publications = new Publisher({
    ...sessionDir,
    clients,
    lotes,
    audit,
    channel,
    lease,
    run: createClaudePublisher({ settings: providerSettings }),
  })
  const modelManifest = createModelManifestSource({ env: process.env })
  const images = createImageStudio({
    ...sessionDir,
    draw: createCodexImageSource({ settings: providerSettings }),
    fit,
  })
  const materials = {
    find: (clientId: string, id: unknown) =>
      library?.isRecreation(clientId, id) === true ? undefined : images.find(clientId, id),
  }
  videos = createVideoStudio({
    ...sessionDir,
    suite,
    images: materials,
    render: createHyperframesRenderer(),
    library,
    converter,
    brand,
  })
  designs = createDesignStudio({
    ...sessionDir,
    suite,
    images: materials,
    render: createDesignRenderer(),
    fonts: (clientId) => brand.ownFonts(clientId),
    palette: (clientId) => brandPalette(brand.sheet(clientId).items),
  })
  const busy = () =>
    (threads?.ids() ?? []).some((id) => {
      const thread = threads?.get(id)
      return thread?.activeRunId() !== undefined || thread?.summary()?.backgroundWork === true
    })
  memory = createMemoryService({ ...sessionDir, busy })
  const memories = createMemories(memory)
  const ask = async (
    threadId: string,
    questions: readonly UserQuestion[],
    signal: AbortSignal,
  ): Promise<UserInputAnswers | null> =>
    (await threads?.get(threadId)?.ask(questions, signal)) ?? null
  const posts = library
  const browsing = createBrowsing({
    channel,
    lease,
    ask,
    savePost: async (post) => (await saveBrandPost(brand, posts, post)).outcome,
  })
  const tools = createAgentTools({
    browsing,
    memories,
    lotes,
    images,
    videos,
    designs,
    library,
    brand,
    tasks,
    clientOf: (threadId) => threads?.get(threadId)?.summary()?.clientId,
    runOf: (threadId) => threads?.get(threadId)?.activeRunId(),
    ask,
  })
  const adapterManager = createSessionAdapterManager({
    broker,
    store,
    settings: providerSettings,
    modelManifest,
    threadIds: () => threads?.ids() ?? [],
    tools,
  })
  providerSettings.subscribe((changes) => {
    for (const change of changes) {
      if (change.kind === "execution" || change.kind === "removed" || change.kind === "created") {
        adapterManager.retire(change.instanceId)
      }
    }
  })
  const clientOf = (id: string) => clients.list().find((client) => client.id === id)
  const mentions = createMentions({
    ...sessionDir,
    client: clientOf,
    library: (clientId) => posts.list(clientId),
  })
  threads = new SessionThreads({
    ...sessionDir,
    create: (threadId, dir, onChange) =>
      new SessionOrchestrator({
        adapters: adapterManager,
        instances: (instanceId) => providerSettings.instance(instanceId),
        client: clientOf,
        brand: (clientId) => brandSummary(brand.sheet(clientId)),
        broker,
        store:
          threadId === MAIN_THREAD_ID
            ? store
            : new StateStore({ selection, ...(dir === undefined ? {} : { dir, threadId }) }),
        cwd: process.cwd(),
        threadId,
        onChange,
        onLimits: (instanceId, limits) => providers.recordLimits(instanceId, limits),
        cancelTools: tools.cancel,
        memory: memories.of(threadId),
        references: mentions.resolve,
      }),
  })
  const conversations = threads
  routines = new Routines({
    ...sessionDir,
    clients,
    runner: {
      start: ({ prompt, clientId, selection, runtimeMode }, threadId) => {
        conversations.releaseIdle(threadId)
        return conversations
          .ensure(threadId)
          .prompt({ text: prompt, clientId, selection, runtimeMode, interactionMode: "default" })
      },
      running: (threadId) => {
        const thread = conversations.get(threadId)
        return thread?.activeRunId() !== undefined || thread?.summary()?.backgroundWork === true
      },
      taken: (threadId) => conversations.get(threadId) !== undefined,
    },
  })
  const providers = createProviderRegistry({
    ...registryOptions,
    settings: providerSettings,
    modelManifest,
  })
  providerSetup = createProviderSetup(
    {
      ...sessionDir,
      settings: providerSettings,
      registry: providers,
      retire: adapterManager.retire,
      busy,
    },
    programs,
  )
  remote = new RemoteAccess({
    ...sessionDir,
    interfaceDir: INTERFACE_DIR,
    clients,
    tailscale: createTailscale(),
  })
  server = await startServer({
    token: env.token,
    allowedOrigins: env.allowedOrigins,
    orchestrator: threads,
    clients,
    ...(folders === undefined ? {} : { clientFolders: folders }),
    lotes,
    library: { ...sessionDir, store: library },
    mentions: {
      files: mentions.files,
      commands: createProviderCommands({ settings: providerSettings, cwd: process.cwd() }),
    },
    brand: { store: brand, bundledFont: (file) => bundledFont(suite, file) },
    tasks,
    routines,
    publications,
    videos: { studio: videos, audit },
    dictation: createDictation({ ...sessionDir, suite, converter }),
    memory: { service: memory, approvals: new LessonApprovals(sessionDir), audit },
    providers,
    providerSetup: { service: providerSetup, audit },
    remote,
    harness: {
      audit,
      grants: [],
      dispatch: () => {
        throw new Error("no tool runtime is installed in this process")
      },
    },
  })

  // A channel that closed before the listener existed still leaves `process.connected`
  // false; that is the same parent death, so take it down instead of announcing ready.
  if (process.send !== undefined && process.connected !== true) {
    shutdown("ipc-disconnect")
    return
  }

  process.stdout.write(`aivora-backend: listening on ${server.host}:${server.port}\n`)
  announceReady(server.port, () => shutdown("ipc-disconnect"))
  memory.start()
  providerSetup.start()
  routines.start()
  remote.start()
  folders?.start()
}

void main().catch(async (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`aivora-backend: ${message}\n`)
  await sendBootFailure(message)
  process.exit(1)
})
