import type {
  AivoraBridge,
  AppUpdateAction,
  AppUpdateBridge,
  AppUpdateState,
  BackendConfig,
  BackgroundBridge,
  BackgroundSettings,
  BackgroundState,
  BrowserAccessAnswer,
  BrowserAccessOffer,
  BrowserAccessOutcome,
  BrowserAgentUse,
  BrowserBridge,
  BrowserOpenOutcome,
  BrowserProfileCommand,
  BrowserProfileOutcome,
  BrowserViewBounds,
  BrowserViewStatus,
  CaptureOutcome,
  ClientDraft,
  ClientFolderBridge,
  ClientFolderOutcome,
  ClientsBridge,
  ClientsOutcome,
  LotesBridge,
  LotesOutcome,
  MediaBridge,
  MediaOutcome,
  MediaTarget,
  MemoryAction,
  MemoryBridge,
  MemoryEntriesOutcome,
  MemoryEntriesRequest,
  MemoryOutcome,
  OpenFolderOutcome,
  PersonLoteCommand,
  PromptAttachment,
  ProviderInstanceMutation,
  ProviderSettings,
  ProviderSetupBridge,
  ProviderSetupCommand,
  ProviderSetupOutcome,
  PublicationCommand,
  PublicationsBridge,
  PublicationsOutcome,
  RemoteBridge,
  RemoteCommand,
  RemoteOutcome,
  SocialNetwork,
  TaskCommand,
  TasksBridge,
  TasksOutcome,
  VaultBridge,
  VaultCommand,
  VaultOutcome,
  VideoBridge,
  VideoOutcome,
  VideoSuiteAction,
} from "@aivora/contracts"
import {
  parseProviderInstanceMutation,
  parseProviderSettings,
  SOCIAL_NETWORKS,
} from "@aivora/contracts"
import { checkViewBounds, type ViewportSize } from "./browser-bounds.ts"
import {
  APP_UPDATE_CHANNEL,
  APP_UPDATE_STATE_CHANNEL,
  BACKEND_CONFIG_CHANNEL,
  BACKGROUND_SETTINGS_CHANGE_CHANNEL,
  BACKGROUND_SETTINGS_CHANNEL,
  BROWSER_ACCESS_ANSWER_CHANNEL,
  BROWSER_ACCESS_CHANNEL,
  BROWSER_AGENT_CHANNEL,
  BROWSER_BLOCKED_CHANNEL,
  BROWSER_BOUNDS_CHANNEL,
  BROWSER_CAPTURE_CHANNEL,
  BROWSER_CLOSE_CHANNEL,
  BROWSER_NETWORK_CHANNEL,
  BROWSER_OPEN_CHANNEL,
  BROWSER_PROFILE_CHANNEL,
  BROWSER_STATUS_CHANNEL,
  CLIENT_FOLDER_CHANNEL,
  CLIENT_FOLDER_FILL_CHANNEL,
  CLIENT_FOLDER_OPEN_CHANNEL,
  CLIENTS_LIST_CHANNEL,
  CLIENTS_SAVE_CHANNEL,
  FOLDER_CHOOSE_CHANNEL,
  LOTES_CHANGE_CHANNEL,
  LOTES_LIST_CHANNEL,
  MEDIA_READ_CHANNEL,
  MEMORY_CHANGE_CHANNEL,
  MEMORY_ENTRIES_CHANNEL,
  MEMORY_OBSIDIAN_CHANNEL,
  MEMORY_STATUS_CHANNEL,
  PROVIDER_SETUP_CHANGE_CHANNEL,
  PROVIDER_SETUP_CHANNEL,
  PROVIDERS_LIST_CHANNEL,
  PROVIDERS_REFRESH_CHANNEL,
  PROVIDERS_SETTINGS_GET_CHANNEL,
  PROVIDERS_SETTINGS_SET_CHANNEL,
  PUBLICATIONS_CHANGE_CHANNEL,
  PUBLICATIONS_LIST_CHANNEL,
  REMOTE_CHANGE_CHANNEL,
  REMOTE_STATUS_CHANNEL,
  SESSION_ARCHIVE_CHANNEL,
  SESSION_DELETE_CHANNEL,
  SESSION_EVENTS_CHANNEL,
  SESSION_FORCE_STOP_CHANNEL,
  SESSION_INTERRUPT_CHANNEL,
  SESSION_PROMPT_CHANNEL,
  SESSION_QUEUE_CHANNEL,
  SESSION_RESPOND_CHANNEL,
  SESSION_REVEAL_CHANNEL,
  SESSION_UNSUBSCRIBE_CHANNEL,
  TASKS_CHANGE_CHANNEL,
  TASKS_LIST_CHANNEL,
  VAULT_CHANGE_CHANNEL,
  VAULT_LIST_CHANNEL,
  VIDEO_STATUS_CHANNEL,
  VIDEO_SUITE_CHANNEL,
} from "./channels.ts"
import { validatePromptAttachments } from "./prompt-attachments.ts"
import type { ProvidersBridge, ProvidersOutcome, RefreshableProviderId } from "./providers.ts"
import type { ProviderSettingsBridge, ProviderSettingsOutcome } from "./providers-settings.ts"
import type {
  SessionBridge,
  SessionFollowFrame,
  SessionSubscribeOutcome,
} from "./session-follow.ts"
import type {
  PromptOptions,
  QueueCommand,
  RespondAnswer,
  SessionCommandOutcome,
  SessionPromptBridge,
  SessionPromptOutcome,
} from "./session-prompt.ts"

/**
 * The preload bridge as a value, built from an injected invoker and an injected listener.
 *
 * `preload.ts` is then one call: `contextBridge.exposeInMainWorld("aivora", createBridge(…))` with
 * `ipcRenderer.invoke` as the invoker and `ipcRenderer.on` as the listener. Splitting it out is what
 * makes the exposed object assertable in Node — its keys, its frozen shape, the one fixed channel
 * each method uses — instead of only being reviewable as source.
 *
 * Nothing here takes a channel from a caller: the renderer holds the named browser methods, one
 * session follow (plus the unsubscribe that ends it), one session prompt and one configuration
 * getter, so the set of things it can ask main for is closed. Holding `open` does not widen what may
 * be loaded either: main checks the allowlist for every document, whoever asked. Following a
 * session (M4) has the same shape: one named request, one channel main pushes on, and main — not the
 * renderer — owns the connection to the backend's event stream. Sending a prompt has it too: one
 * string in, one turn's outcome back, and main is the one that reaches the backend.
 */

/** How the bridge reaches main: `ipcRenderer.invoke`, and nothing else is ever called. */
export type BridgeInvoke = (channel: string, ...args: unknown[]) => Promise<unknown>

/**
 * How the bridge hears what main pushes, and how it stops hearing it: one channel, one handler, one
 * release. `preload.ts` hands over `ipcRenderer.on`/`removeListener`; a test hands over its own.
 */
export type BridgeListen = (channel: string, handler: (payload: unknown) => void) => () => void

/** A bridge built with no listener can ask, and will never be handed a frame. */
const NO_LISTENER: BridgeListen = () => () => {}

/**
 * The bridge this app's preload exposes: the contract's own surface plus M4's session follow and
 * the one prompt method that makes the harness usable by a person.
 *
 * The extra members are declared here rather than in `@aivora/contracts` because each is a fact
 * about this app's own wire (`./session-follow.ts`, `./session-prompt.ts`); the window's declared
 * type (`Window.aivora`) stays `AivoraBridge`, which this value still satisfies.
 */
export type AivoraWindowBridge = AivoraBridge &
  ProvidersBridge &
  ProviderSettingsBridge &
  ClientsBridge &
  ClientFolderBridge &
  LotesBridge &
  TasksBridge &
  PublicationsBridge &
  VaultBridge &
  VideoBridge &
  AppUpdateBridge &
  BackgroundBridge &
  RemoteBridge &
  MemoryBridge &
  ProviderSetupBridge &
  MediaBridge & {
    readonly session: SessionBridge & SessionPromptBridge
  }

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createBridge(
  invoke: BridgeInvoke,
  listen: BridgeListen = NO_LISTENER,
  viewport: () => ViewportSize | undefined = () => undefined,
): AivoraWindowBridge {
  const browser: BrowserBridge = Object.freeze({
    open: async (url?: string, clientId?: string): Promise<BrowserOpenOutcome> =>
      (await invoke(
        BROWSER_OPEN_CHANNEL,
        url,
        ...(clientId === undefined ? [] : [clientId]),
      )) as BrowserOpenOutcome,
    // Nothing main answers is handed back: `close` is a request, not a read.
    close: async (byPerson?: boolean): Promise<void> => {
      await invoke(BROWSER_CLOSE_CHANNEL, ...(byPerson === true ? [true] : []))
    },
    status: async (): Promise<BrowserViewStatus> =>
      (await invoke(BROWSER_STATUS_CHANNEL)) as BrowserViewStatus,
    setBounds: async (bounds: BrowserViewBounds | null, clientId?: string): Promise<void> => {
      const checked = checkViewBounds(bounds, viewport())
      if (!checked.ok) throw new TypeError(`browser bounds rejected: ${checked.message}`)
      await invoke(
        BROWSER_BOUNDS_CHANNEL,
        checked.bounds,
        ...(clientId === undefined ? [] : [clientId]),
      )
    },
    profile: async (command: BrowserProfileCommand): Promise<BrowserProfileOutcome> =>
      (await invoke(BROWSER_PROFILE_CHANNEL, command)) as BrowserProfileOutcome,
    onBlocked: (handler: (origin: string) => void): (() => void) =>
      listen(BROWSER_BLOCKED_CHANNEL, (origin) => {
        if (typeof origin === "string") handler(origin)
      }),
    onNetwork: (handler: (network: SocialNetwork | null) => void): (() => void) =>
      listen(BROWSER_NETWORK_CHANNEL, (network) => {
        handler(SOCIAL_NETWORKS.find((known) => known === network) ?? null)
      }),
    onAgent: (handler: (use: BrowserAgentUse | null) => void): (() => void) =>
      listen(BROWSER_AGENT_CHANNEL, (use) => {
        handler(use as BrowserAgentUse | null)
      }),
    capture: async (clientId: string): Promise<CaptureOutcome> =>
      (await invoke(BROWSER_CAPTURE_CHANNEL, clientId)) as CaptureOutcome,
    onAccess: (handler: (offer: BrowserAccessOffer | null) => void): (() => void) =>
      listen(BROWSER_ACCESS_CHANNEL, (offer) => {
        handler(offer as BrowserAccessOffer | null)
      }),
    answerAccess: async (answer: BrowserAccessAnswer): Promise<BrowserAccessOutcome> =>
      (await invoke(BROWSER_ACCESS_ANSWER_CHANNEL, answer)) as BrowserAccessOutcome,
  })

  /**
   * The release of the one subscription this bridge holds. One window follows one session, so a
   * second `follow` is "I want this session, not that one": the previous release runs first, and
   * two listeners can never draw the same stream twice.
   */
  let releaseActive: (() => void) | undefined

  // M4: one request, one callback. The renderer never names a session or a channel: main follows
  // the session this launch is running, answers whether the stream is open, and pushes each frame
  // back over the same channel for as long as the subscription lasts.
  // The prompt is the same shape from the other side: one text, and main sends it.
  const session: SessionBridge & SessionPromptBridge = Object.freeze({
    follow: async (
      onFrame: (frame: SessionFollowFrame) => void,
      threadId?: string,
    ): Promise<SessionSubscribeOutcome> => {
      if (typeof onFrame !== "function") {
        return {
          ok: false,
          refusal: {
            code: "stream_failed",
            message: "following a session needs a function to hand each frame to",
          },
        }
      }

      releaseActive?.()
      releaseActive = listen(SESSION_EVENTS_CHANNEL, (payload) => {
        const frame = payload as SessionFollowFrame & { readonly threadId?: string }
        if (threadId !== undefined && frame.threadId !== threadId) return
        onFrame(frame)
      })

      try {
        return (await invoke(
          SESSION_EVENTS_CHANNEL,
          ...(threadId === undefined ? [] : [threadId]),
        )) as SessionSubscribeOutcome
      } catch (error) {
        releaseActive?.()
        releaseActive = undefined
        return {
          ok: false,
          refusal: {
            code: "stream_failed",
            message: `the window could not follow the session: ${messageOf(error)}`,
          },
        }
      }
    },
    // The unsubscribe: this side stops hearing first, so no frame is drawn after the request, and
    // then main is told to close its stream.
    stop: async (): Promise<void> => {
      const release = releaseActive
      releaseActive = undefined
      release?.()
      await invoke(SESSION_UNSUBSCRIBE_CHANNEL)
    },
    prompt: async (
      text: string,
      attachments?: readonly PromptAttachment[],
      options?: PromptOptions,
    ): Promise<SessionPromptOutcome> => {
      const checked = validatePromptAttachments(attachments)
      if (!checked.ok) throw new Error(`prompt attachments rejected: ${checked.message}`)
      const args: unknown[] =
        options !== undefined
          ? [text, checked.attachments, options]
          : checked.attachments.length === 0
            ? [text]
            : [text, attachments]
      return (await invoke(SESSION_PROMPT_CHANNEL, ...args)) as SessionPromptOutcome
    },
    interrupt: async (threadId?: string): Promise<SessionCommandOutcome> =>
      (await invoke(
        SESSION_INTERRUPT_CHANNEL,
        ...(threadId === undefined ? [] : [threadId]),
      )) as SessionCommandOutcome,
    forceStop: async (threadId?: string): Promise<SessionCommandOutcome> =>
      (await invoke(
        SESSION_FORCE_STOP_CHANNEL,
        ...(threadId === undefined ? [] : [threadId]),
      )) as SessionCommandOutcome,
    queue: async (command: QueueCommand): Promise<SessionCommandOutcome> =>
      (await invoke(SESSION_QUEUE_CHANNEL, command)) as SessionCommandOutcome,
    respond: async (answer: RespondAnswer): Promise<SessionCommandOutcome> =>
      (await invoke(SESSION_RESPOND_CHANNEL, answer)) as SessionCommandOutcome,
    archive: async (threadId: string, archived: boolean): Promise<SessionCommandOutcome> =>
      (await invoke(SESSION_ARCHIVE_CHANNEL, threadId, archived)) as SessionCommandOutcome,
    remove: async (threadId: string): Promise<SessionCommandOutcome> =>
      (await invoke(SESSION_DELETE_CHANNEL, threadId)) as SessionCommandOutcome,
    reveal: async (): Promise<void> => {
      await invoke(SESSION_REVEAL_CHANNEL)
    },
  })

  return Object.freeze({
    getBackendConfig: async (): Promise<BackendConfig> =>
      (await invoke(BACKEND_CONFIG_CHANNEL)) as BackendConfig,
    browser,
    session,
    listProviders: async (): Promise<ProvidersOutcome> =>
      (await invoke(PROVIDERS_LIST_CHANNEL)) as ProvidersOutcome,
    refreshProviders: async (
      instanceId?: RefreshableProviderId,
      refreshModels?: boolean,
    ): Promise<ProvidersOutcome> =>
      (await invoke(PROVIDERS_REFRESH_CHANNEL, instanceId, refreshModels)) as ProvidersOutcome,
    getProviderSettings: async (): Promise<ProviderSettingsOutcome> =>
      (await invoke(PROVIDERS_SETTINGS_GET_CHANNEL)) as ProviderSettingsOutcome,
    setProviderSettings: async (
      settings: ProviderSettings | ProviderInstanceMutation,
    ): Promise<ProviderSettingsOutcome> => {
      const isMutation =
        typeof settings === "object" &&
        settings !== null &&
        "operation" in (settings as Record<string, unknown>)
      if (isMutation) {
        const checked = parseProviderInstanceMutation(settings)
        if (!checked.ok) throw new TypeError(`provider settings rejected: ${checked.error}`)
        return (await invoke(
          PROVIDERS_SETTINGS_SET_CHANNEL,
          checked.value,
        )) as ProviderSettingsOutcome
      }
      const checked = parseProviderSettings(settings)
      if (!checked.ok) throw new TypeError(`provider settings rejected: ${checked.error}`)
      return (await invoke(
        PROVIDERS_SETTINGS_SET_CHANNEL,
        checked.value,
      )) as ProviderSettingsOutcome
    },
    listClients: async (): Promise<ClientsOutcome> =>
      (await invoke(CLIENTS_LIST_CHANNEL)) as ClientsOutcome,
    saveClient: async (draft: ClientDraft): Promise<ClientsOutcome> =>
      (await invoke(CLIENTS_SAVE_CHANNEL, draft)) as ClientsOutcome,
    clientFolder: async (clientId: string): Promise<ClientFolderOutcome> =>
      (await invoke(CLIENT_FOLDER_CHANNEL, clientId)) as ClientFolderOutcome,
    fillClientFolder: async (clientId: string): Promise<ClientFolderOutcome> =>
      (await invoke(CLIENT_FOLDER_FILL_CHANNEL, clientId)) as ClientFolderOutcome,
    openClientFolder: async (clientId: string, pieceId?: string): Promise<OpenFolderOutcome> =>
      (await invoke(CLIENT_FOLDER_OPEN_CHANNEL, clientId, pieceId)) as OpenFolderOutcome,
    chooseFolder: async (): Promise<string | null> =>
      (await invoke(FOLDER_CHOOSE_CHANNEL)) as string | null,
    listLotes: async (): Promise<LotesOutcome> =>
      (await invoke(LOTES_LIST_CHANNEL)) as LotesOutcome,
    changeLote: async (command: PersonLoteCommand): Promise<LotesOutcome> =>
      (await invoke(LOTES_CHANGE_CHANNEL, command)) as LotesOutcome,
    listTasks: async (): Promise<TasksOutcome> =>
      (await invoke(TASKS_LIST_CHANNEL)) as TasksOutcome,
    changeTask: async (command: TaskCommand): Promise<TasksOutcome> =>
      (await invoke(TASKS_CHANGE_CHANNEL, command)) as TasksOutcome,
    listPublications: async (): Promise<PublicationsOutcome> =>
      (await invoke(PUBLICATIONS_LIST_CHANNEL)) as PublicationsOutcome,
    changePublication: async (command: PublicationCommand): Promise<PublicationsOutcome> =>
      (await invoke(PUBLICATIONS_CHANGE_CHANNEL, command)) as PublicationsOutcome,
    readMedia: async (target: MediaTarget): Promise<MediaOutcome> =>
      (await invoke(MEDIA_READ_CHANNEL, target)) as MediaOutcome,
    listVault: async (): Promise<VaultOutcome> =>
      (await invoke(VAULT_LIST_CHANNEL)) as VaultOutcome,
    changeVault: async (command: VaultCommand): Promise<VaultOutcome> =>
      (await invoke(VAULT_CHANGE_CHANNEL, command)) as VaultOutcome,
    providerSetup: async (): Promise<ProviderSetupOutcome> =>
      (await invoke(PROVIDER_SETUP_CHANNEL)) as ProviderSetupOutcome,
    changeProviderSetup: async (command: ProviderSetupCommand): Promise<ProviderSetupOutcome> =>
      (await invoke(PROVIDER_SETUP_CHANGE_CHANNEL, command)) as ProviderSetupOutcome,
    memoryStatus: async (): Promise<MemoryOutcome> =>
      (await invoke(MEMORY_STATUS_CHANNEL)) as MemoryOutcome,
    changeMemory: async (action: MemoryAction): Promise<MemoryOutcome> =>
      (await invoke(MEMORY_CHANGE_CHANNEL, action)) as MemoryOutcome,
    memoryEntries: async (request: MemoryEntriesRequest): Promise<MemoryEntriesOutcome> =>
      (await invoke(MEMORY_ENTRIES_CHANNEL, request)) as MemoryEntriesOutcome,
    setObsidianFolder: async (folder: string | null): Promise<MemoryOutcome> =>
      (await invoke(MEMORY_OBSIDIAN_CHANNEL, folder)) as MemoryOutcome,
    videoStatus: async (): Promise<VideoOutcome> =>
      (await invoke(VIDEO_STATUS_CHANNEL)) as VideoOutcome,
    changeVideoSuite: async (action: VideoSuiteAction): Promise<VideoOutcome> =>
      (await invoke(VIDEO_SUITE_CHANNEL, action)) as VideoOutcome,
    backgroundSettings: async (): Promise<BackgroundState> =>
      (await invoke(BACKGROUND_SETTINGS_CHANNEL)) as BackgroundState,
    changeBackgroundSettings: async (
      change: Partial<BackgroundSettings>,
    ): Promise<BackgroundState> =>
      (await invoke(BACKGROUND_SETTINGS_CHANGE_CHANNEL, change)) as BackgroundState,
    remoteStatus: async (): Promise<RemoteOutcome> =>
      (await invoke(REMOTE_STATUS_CHANNEL)) as RemoteOutcome,
    changeRemote: async (command: RemoteCommand): Promise<RemoteOutcome> =>
      (await invoke(REMOTE_CHANGE_CHANNEL, command)) as RemoteOutcome,
    appUpdate: async (): Promise<AppUpdateState> =>
      (await invoke(APP_UPDATE_CHANNEL)) as AppUpdateState,
    changeAppUpdate: async (action: AppUpdateAction): Promise<AppUpdateState> =>
      (await invoke(APP_UPDATE_CHANNEL, action)) as AppUpdateState,
    onAppUpdate: (handler: (state: AppUpdateState) => void): (() => void) =>
      listen(APP_UPDATE_STATE_CHANNEL, (state) => {
        handler(state as AppUpdateState)
      }),
  })
}
