import { mkdirSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { isSessionThreadId, socialNetwork } from "@aivora/contracts"
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  powerSaveBlocker,
  protocol,
  safeStorage,
  session,
  shell,
  Tray,
  type WebContents,
} from "electron"
import { MacUpdater, NsisUpdater } from "electron-updater"
import { type AppUpdates, createAppUpdates } from "./app-updates.ts"
import { type BackendHandle, createQuitGuard, routeMainFailure, startBackend } from "./backend.ts"
import { type BackendSupervisor, createBackendSupervisor } from "./backend-supervisor.ts"
import { type Background, createBackground } from "./background.ts"
import { createBrowserAccess } from "./browser-access.ts"
import { createBrowserAgent } from "./browser-agent.ts"
import { createBrowserCapture } from "./browser-capture.ts"
import {
  type BrowserEvent,
  type BrowserHost,
  type BrowserOpenResult,
  createBrowserHost,
} from "./browser-host.ts"
import { isSignInPage, parseAllowedOrigins } from "./browser-policy.ts"
import { createBrowserProfiles } from "./browser-profiles.ts"
import { type BrowserService, createBrowserService } from "./browser-service.ts"
import { type BrowserSurface, createBrowserSurface } from "./browser-surface.ts"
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
import { createClientFolderClient } from "./client-folder.ts"
import { createClientsClient } from "./clients.ts"
import { externalUrl } from "./external-links.ts"
import { runAcceptanceProbe } from "./harness.ts"
import { answerImageFit } from "./image-fit.ts"
import {
  APP_ID,
  APP_NAME,
  APP_SCHEME,
  APP_URL,
  interfaceFile,
  originOf,
  withoutDevelopmentVariables,
  withoutRedirectingSwitches,
} from "./installed-app.ts"
import { createLotesClient } from "./lotes.ts"
import { macMenu } from "./mac-menu.ts"
import { readMedia } from "./media.ts"
import { createMemoryClient } from "./memory.ts"
import { pieceFiles } from "./piece-files.ts"
import { createSecretsStore } from "./provider-env-store.ts"
import { createProviderSetupClient } from "./provider-setup.ts"
import { createProvidersClient } from "./providers.ts"
import { createProviderSettingsClient } from "./providers-settings.ts"
import { createPublicationsClient } from "./publications.ts"
import { createRemoteClient } from "./remote.ts"
import {
  createSessionFollower,
  type SessionSubscribeOutcome,
  type SessionSubscription,
} from "./session-follow.ts"
import { createSessionPrompter } from "./session-prompt.ts"
import { createTasksClient } from "./tasks.ts"
import { createLaunchToken } from "./token.ts"
import { answerVaultRequest, createVault } from "./vault.ts"
import { createVideoClient } from "./video.ts"
import { guardWindowPermissions } from "./window-permissions.ts"

if (app.isPackaged) {
  withoutDevelopmentVariables(process.env)
  withoutRedirectingSwitches(app.commandLine)
  app.setName(APP_NAME)
  app.setPath("userData", join(app.getPath("appData"), APP_NAME))
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    },
  ])
}

/**
 * Electron main: one window, one backend child process, one bearer per backend process.
 *
 * The renderer never gets Node: `contextIsolation` on, `nodeIntegration` off, `sandbox`
 * on, and a preload bridge that exposes only the loopback base URL and this launch's
 * bearer. Everything else the window needs goes over HTTP to the backend (H-021).
 */

/** Time the page gets to settle before a screenshot, so the status text is painted. */
const SHOT_SETTLE_MS = 1_200
const MAC = process.platform === "darwin"

let mainWindow: BrowserWindow | undefined
let backend: BackendSupervisor | undefined
let browser: BrowserHost | undefined
let browserService: BrowserService | undefined
let browserSurface: BrowserSurface | undefined
let updates: AppUpdates | undefined
let background: Background | undefined
const quitGuard = createQuitGuard()

function log(message: string): void {
  // Never include the bearer: it is not part of any message in this file.
  process.stdout.write(`[aivora] ${message}\n`)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function showStartFailure(error: unknown): void {
  if (app.isPackaged) dialog.showErrorBox("Aivora no se pudo abrir", messageOf(error))
}

/**
 * Routes a startup failure: a hard exit only when nothing is running, otherwise the
 * graceful quit path that stops the live backend child before Electron leaves.
 */
function failMain(error: unknown): void {
  log(`main failed: ${messageOf(error)}`)
  showStartFailure(error)
  const handle = backend
  routeMainFailure({
    stopBackend: handle === undefined ? undefined : () => handle.stop(),
    gracefulQuit: () => app.quit(),
    hardExit: (code) => app.exit(code),
  })
}

function requireRendererUrl(): string {
  const url = process.env.AIVORA_RENDERER_URL
  if (url === undefined || url.length === 0) {
    throw new Error("AIVORA_RENDERER_URL is required outside the installed app: use pnpm dev")
  }
  return url
}

/**
 * The embedded browser's declared allowlist (S5 b), from
 * `AIVORA_BROWSER_ALLOWED_ORIGINS` as a JSON array of `scheme://host[:port]` origins. Development
 * only, and only for conversations without a client: a client's origins come from its settings.
 *
 * Unset, malformed, or with a rejected entry it allows nothing: default deny, with the
 * refusal logged, because a list the app cannot read must never widen what may load.
 */
function browserAllowlistFromEnv(): readonly string[] {
  if (app.isPackaged) return []
  const denied = "default deny: nothing will load"
  const raw = process.env.AIVORA_BROWSER_ALLOWED_ORIGINS
  if (raw === undefined || raw.trim().length === 0) {
    log(`browser allowlist not declared; ${denied}`)
    return []
  }

  let declared: unknown
  try {
    declared = JSON.parse(raw)
  } catch (error) {
    log(`browser allowlist ignored (${messageOf(error)}); ${denied}`)
    return []
  }

  if (!Array.isArray(declared) || declared.some((entry) => typeof entry !== "string")) {
    log(`browser allowlist ignored (expected a JSON array of origin strings); ${denied}`)
    return []
  }

  const parsed = parseAllowedOrigins(declared as string[])
  for (const rejection of parsed.rejected) {
    log(`browser allowlist entry rejected (${rejection.reason}): ${rejection.entry}`)
  }
  log(`browser allowlist: ${parsed.origins.length === 0 ? denied : parsed.origins.join(", ")}`)
  return parsed.origins
}

/**
 * The allowlisted start page the window-chrome button opens when it is given no URL: the same
 * `AIVORA_BROWSER_URL` the launch hook below already uses (S5 a).
 *
 * Unset or blank there is no start page, and `createBrowserSurface` answers a `no_start_page`
 * refusal that names it — a button that clicked into silence would be worse than one that refuses.
 */
function browserStartPageFromEnv(): string | undefined {
  const raw = process.env.AIVORA_BROWSER_URL
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  return trimmed.length === 0 ? undefined : trimmed
}

/** Every observation the browser surface makes, on the app's log (audit input, §7). */
function logBrowserEvent(event: BrowserEvent): void {
  // The audit lives in the backend (§7), so every observation is forwarded to it as well as logged
  // here: a navigation is a `webview.navigate` record and a refusal a `webview.refused` one.
  browserService?.forward(event)

  switch (event.type) {
    case "opened":
      log(`browser opened profile=${event.profileId} partition=${event.partition} -> ${event.url}`)
      return
    case "navigated":
      log(`browser navigated profile=${event.profileId} -> ${event.url}`)
      return
    case "refused":
      log(`browser refused (${event.refusal.reason}): ${event.refusal.message}`)
      return
    case "teardown_failed":
      log(`browser teardown failed on ${event.partition}: ${event.message}`)
      return
    case "closed":
      log(`browser closed profile=${event.profileId} partition=${event.partition}`)
      return
  }
}

/**
 * Opening the embedded browser at a URL, from main: the launch hook's path, unmediated and without
 * the surface's one-view policy, because it runs before anyone can ask for anything. The window
 * chrome does not come through here: it asks `createBrowserSurface`, which refuses a second open.
 * Throws only when there is no window to host it.
 */
function openBrowser(url: string): Promise<BrowserOpenResult> {
  const host = browser
  if (host === undefined) {
    throw new Error("the embedded browser needs a window; openBrowser ran before one existed")
  }
  return host.open(url)
}

/** Closing it: idempotent, and safe when nothing was ever opened. */
async function closeBrowser(): Promise<void> {
  const surface = browserSurface
  if (surface !== undefined) {
    await surface.close()
    return
  }
  await browser?.close()
}

function captureWindow(window: BrowserWindow, shotPath: string): void {
  setTimeout(() => {
    if (window.isDestroyed()) return
    void window.webContents
      .capturePage()
      .then(async (image) => {
        const png = image.toPNG()
        await writeFile(shotPath, png)
        const size = image.getSize()
        log(`captured window ${String(size.width)}x${String(size.height)} -> ${shotPath}`)
      })
      .catch((error: unknown) => {
        log(`screenshot failed: ${messageOf(error)}`)
      })
  }, SHOT_SETTLE_MS)
}

function revealWindow(): void {
  if (mainWindow === undefined || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

async function trayFactory(): Promise<(() => Tray) | undefined> {
  if (process.platform !== "win32") return undefined
  const icon = await app.getFileIcon(process.execPath, { size: "normal" }).catch(() => undefined)
  if (icon === undefined || icon.isEmpty()) {
    log("no tray icon image is available; closing the window quits the app")
    return undefined
  }
  return () => {
    const tray = new Tray(icon)
    tray.setToolTip(APP_NAME)
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Abrir Aivora", click: revealWindow },
        { type: "separator" },
        { label: "Salir", click: () => app.quit() },
      ]),
    )
    tray.on("click", revealWindow)
    return tray
  }
}

function serveInterface(): void {
  const root = join(__dirname, "web")
  protocol.handle(APP_SCHEME, (request) => {
    const file = interfaceFile(root, request.url)
    return file === undefined
      ? new Response(null, { status: 404 })
      : net.fetch(pathToFileURL(file).href)
  })
}

function documentsFolder(): string | undefined {
  try {
    return app.getPath("documents")
  } catch (error) {
    log(`the documents folder is not available: ${messageOf(error)}`)
    return undefined
  }
}

async function chooseFolder(): Promise<string | null> {
  const window = mainWindow
  if (window === undefined || window.isDestroyed()) return null
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    title: "Elige la carpeta del cliente",
    buttonLabel: "Elegir carpeta",
    properties: ["openDirectory", "createDirectory"],
  })
  return canceled ? null : (filePaths[0] ?? null)
}

function createUpdater(): MacUpdater | NsisUpdater {
  const updater = MAC ? new MacUpdater() : new NsisUpdater()
  updater.autoDownload = false
  updater.autoInstallOnAppQuit = false
  updater.disableWebInstaller = true
  updater.logger = { info: log, warn: log, error: log }
  return updater
}

function openExternalLink(raw: string): void {
  const url = externalUrl(raw)
  if (url === undefined) {
    log("external link refused: only http and https open outside the app")
    return
  }
  void shell.openExternal(url).catch(() => log("the system browser could not open the link"))
}

async function offerBackendRetry(supervisor: BackendSupervisor): Promise<void> {
  const window = mainWindow
  if (window === undefined || window.isDestroyed()) return
  if (!window.isVisible()) revealWindow()
  const { response } = await dialog.showMessageBox(window, {
    type: "error",
    title: "Aivora",
    message: "El servicio de Aivora se detuvo",
    detail: "Se intentó reiniciar varias veces sin éxito. El chat no funciona hasta que vuelva.",
    buttons: ["Reintentar", "Cerrar Aivora"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  })
  if (response === 0) supervisor.retry()
  else app.quit()
}

function createWindow(rendererUrl: string): BrowserWindow {
  if (mainWindow !== undefined && !mainWindow.isDestroyed()) {
    mainWindow.focus()
    return mainWindow
  }

  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    show: true,
    title: "Aivora",
    backgroundColor: "#0a0a0b",
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#0a0a0b", symbolColor: "#a1a1aa", height: 39 },
    trafficLightPosition: { x: 16, y: 12 },
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // M1 renders a local view only; no embedded guests yet.
      webviewTag: false,
    },
  })

  // One window means no second one opened from content.
  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternalLink(url)
    return { action: "deny" }
  })
  window.webContents.on("will-navigate", (event, target) => {
    if (target !== rendererUrl) event.preventDefault()
  })

  window.webContents.once("did-finish-load", () => {
    log(`renderer loaded: ${rendererUrl}`)
    const shotPath = process.env.AIVORA_SHOT_PATH
    // With the acceptance harness attached, the probe owns the capture.
    if (shotPath !== undefined && shotPath.length > 0 && !process.env.AIVORA_HARNESS_OUT) {
      captureWindow(window, shotPath)
    }
  })

  void window.loadURL(rendererUrl)
  return window
}

async function start(): Promise<void> {
  const rendererUrl = app.isPackaged ? APP_URL : requireRendererUrl()
  const rendererOrigin = originOf(rendererUrl)
  const workspace = app.isPackaged ? join(app.getPath("userData"), "workspace") : undefined
  if (workspace !== undefined) {
    mkdirSync(workspace, { recursive: true })
    serveInterface()
  }

  const supervisor = createBackendSupervisor({
    start: (signal) =>
      startBackend({
        entry: join(__dirname, "backend.cjs"),
        // Fresh per backend, in memory only: not reused, not on disk, not in argv, not logged.
        token: createLaunchToken(),
        allowedOrigins: [rendererOrigin],
        dataDir: app.getPath("userData"),
        documentsDir: documentsFolder(),
        cwd: workspace,
        signal,
        onLog: log,
      }),
    onRestarted: (restarted) => {
      serveBrowserCalls(restarted)
      pushProviderSecrets()
      refollow?.()
    },
    onGiveUp: () => {
      void offerBackendRetry(supervisor)
    },
    onLog: log,
  })
  backend = supervisor

  let handle: BackendHandle
  try {
    handle = await supervisor.start()
  } catch (error) {
    log(`backend failed to start: ${messageOf(error)}`)
    showStartFailure(error)
    // No live handle exists here: `startBackend` already killed the failing child.
    routeMainFailure({
      gracefulQuit: () => app.quit(),
      hardExit: (code) => app.exit(code),
    })
    return
  }

  const baseUrl = (): string | undefined => {
    const current = supervisor.current()
    return current === undefined ? undefined : `http://127.0.0.1:${String(current.port)}`
  }
  const token = (): string => supervisor.current()?.token ?? ""

  ipcMain.handle(BACKEND_CONFIG_CHANNEL, () => ({ baseUrl: baseUrl() ?? "", token: token() }))

  // M4: the window follows a session without owning a socket. Main holds the one connection the
  // backend's event stream needs — with this launch's bearer and the renderer's Origin — and pushes
  // every frame to the window as it arrives, over the subscription's own channel. A live session
  // never ends, so main answering once at the end would leave the window drawing nothing; the
  // subscription is the answer, and the end frame is one more frame. With no session running the
  // backend answers 404 and the window gets a `no_session_running` refusal that says so.
  const sessionFollower = createSessionFollower({
    baseUrl,
    token,
    origin: () => rendererOrigin,
    onLog: log,
  })

  // One window, one subscription: a second ask replaces the first, and the unsubscribe ends it.
  let following: SessionSubscription | undefined
  let refollow: (() => void) | undefined
  const stopFollowing = (): void => {
    const subscription = following
    following = undefined
    refollow = undefined
    subscription?.stop()
  }

  const follow = (sender: WebContents, threadId?: string): Promise<SessionSubscribeOutcome> => {
    stopFollowing()
    const subscription = sessionFollower.subscribe((frame) => {
      if (sender.isDestroyed()) {
        subscription.stop()
        return
      }
      sender.send(SESSION_EVENTS_CHANNEL, { ...frame, threadId })
    }, threadId)
    following = subscription
    refollow = () => {
      void follow(sender, threadId)
    }
    // A window that goes away has no one left to draw the stream: the subscription goes with it.
    sender.removeListener("destroyed", stopFollowing)
    sender.once("destroyed", stopFollowing)
    return subscription.established
  }
  ipcMain.handle(SESSION_EVENTS_CHANNEL, (event, threadId?: unknown) => {
    if (threadId === undefined || isSessionThreadId(threadId)) return follow(event.sender, threadId)
    stopFollowing()
    return { ok: false, refusal: { code: "stream_failed", message: "the thread is not valid" } }
  })
  ipcMain.handle(SESSION_UNSUBSCRIBE_CHANNEL, () => {
    stopFollowing()
  })

  // The send the chat needs: the window hands over one text, main posts it to the backend's prompt
  // route with the same bearer and Origin, and the window is answered with the turn's own outcome —
  // the stop reason and what it spent, or the refusal that says why nothing ran. The renderer still
  // owns no socket and names no route.
  const sessionPrompter = createSessionPrompter({
    baseUrl,
    token,
    origin: () => rendererOrigin,
    onLog: log,
  })
  ipcMain.handle(
    SESSION_PROMPT_CHANNEL,
    (_event, text: unknown, attachments?: unknown, options?: unknown) =>
      sessionPrompter.prompt(text, attachments, options),
  )
  ipcMain.handle(SESSION_INTERRUPT_CHANNEL, (_event, threadId?: unknown) =>
    sessionPrompter.interrupt(threadId),
  )
  ipcMain.handle(SESSION_FORCE_STOP_CHANNEL, (_event, threadId?: unknown) =>
    sessionPrompter.forceStop(threadId),
  )
  ipcMain.handle(SESSION_QUEUE_CHANNEL, (_event, command: unknown) =>
    sessionPrompter.queue(command),
  )
  ipcMain.handle(SESSION_RESPOND_CHANNEL, (_event, answer: unknown) =>
    sessionPrompter.respond(answer),
  )
  ipcMain.handle(SESSION_ARCHIVE_CHANNEL, (_event, threadId: unknown, archived: unknown) =>
    sessionPrompter.archive(threadId, archived),
  )
  ipcMain.handle(SESSION_DELETE_CHANNEL, (_event, threadId: unknown) =>
    sessionPrompter.remove(threadId),
  )
  ipcMain.handle(SESSION_REVEAL_CHANNEL, revealWindow)

  const providersClient = createProvidersClient({
    baseUrl,
    token,
    origin: () => rendererOrigin,
  })
  ipcMain.handle(PROVIDERS_LIST_CHANNEL, () => providersClient.list())
  ipcMain.handle(
    PROVIDERS_REFRESH_CHANNEL,
    (_event, providerId?: unknown, refreshModels?: unknown) =>
      providersClient.refresh(providerId, refreshModels),
  )

  const providerSettingsClient = createProviderSettingsClient({
    baseUrl,
    token,
    origin: () => rendererOrigin,
    store: createSecretsStore({
      filePath: join(app.getPath("userData"), "providers-secrets.json"),
      cipher: safeStorage,
    }),
  })
  ipcMain.handle(PROVIDERS_SETTINGS_GET_CHANNEL, () => providerSettingsClient.get())
  ipcMain.handle(PROVIDERS_SETTINGS_SET_CHANNEL, (_event, settings?: unknown) =>
    providerSettingsClient.set(settings),
  )
  const pushProviderSecrets = (): void => {
    void providerSettingsClient.pushSecrets().then(
      (outcome) => {
        if (!outcome.ok) log(`provider secrets were not pushed: ${outcome.refusal.message}`)
      },
      () => {
        log("provider secrets were not pushed")
      },
    )
  }
  pushProviderSecrets()

  const clientsClient = createClientsClient({
    baseUrl,
    token,
    origin: () => rendererOrigin,
  })
  ipcMain.handle(CLIENTS_LIST_CHANNEL, () => clientsClient.list())
  ipcMain.handle(CLIENTS_SAVE_CHANNEL, (_event, draft?: unknown) => clientsClient.save(draft))

  const clientFolders = createClientFolderClient({
    baseUrl,
    token,
    origin: () => rendererOrigin,
    openFolder: (path) => shell.openPath(path),
    showFile: (path) => shell.showItemInFolder(path),
  })
  ipcMain.handle(CLIENT_FOLDER_CHANNEL, (_event, clientId?: unknown) =>
    clientFolders.status(clientId),
  )
  ipcMain.handle(CLIENT_FOLDER_FILL_CHANNEL, (_event, clientId?: unknown) =>
    clientFolders.fill(clientId),
  )
  ipcMain.handle(CLIENT_FOLDER_OPEN_CHANNEL, (_event, clientId?: unknown, pieceId?: unknown) =>
    clientFolders.open(clientId, pieceId),
  )
  ipcMain.handle(FOLDER_CHOOSE_CHANNEL, chooseFolder)

  const lotesClient = createLotesClient({
    baseUrl,
    token,
    origin: () => rendererOrigin,
  })
  ipcMain.handle(LOTES_LIST_CHANNEL, () => lotesClient.list())
  ipcMain.handle(LOTES_CHANGE_CHANNEL, (_event, command?: unknown) => lotesClient.change(command))
  ipcMain.handle(MEDIA_READ_CHANNEL, (_event, target?: unknown) =>
    readMedia(app.getPath("userData"), target),
  )

  const vault = createVault({
    filePath: join(app.getPath("userData"), "vault.json"),
    cipher: safeStorage,
    onLog: log,
  })
  const access = createBrowserAccess({
    vault,
    onOffer: (offer) => {
      if (mainWindow === undefined || mainWindow.isDestroyed()) return
      mainWindow.webContents.send(BROWSER_ACCESS_CHANNEL, offer)
    },
  })
  ipcMain.handle(BROWSER_ACCESS_ANSWER_CHANNEL, (_event, answer?: unknown) => access.answer(answer))

  const profiles = createBrowserProfiles({
    filePath: join(app.getPath("userData"), "browser-profiles.json"),
    partitionsDir: join(app.getPath("sessionData"), "Partitions"),
    sessionOf: (partition) => session.fromPartition(partition),
    closeView: async (clientId) => {
      if (browser?.clientId === clientId) await closeBrowser()
    },
    forgetAccesses: vault.forgetAccesses,
    onLog: log,
  })
  await profiles.finishDeletions()
  ipcMain.handle(BROWSER_PROFILE_CHANNEL, (_event, command: unknown) => profiles.run(command))

  const tasksClient = createTasksClient({
    baseUrl,
    token,
    origin: () => rendererOrigin,
  })
  ipcMain.handle(TASKS_LIST_CHANNEL, () => tasksClient.list())
  ipcMain.handle(TASKS_CHANGE_CHANNEL, (_event, command?: unknown) => tasksClient.change(command))

  const publicationsClient = createPublicationsClient({
    baseUrl,
    token,
    origin: () => rendererOrigin,
  })
  ipcMain.handle(PUBLICATIONS_LIST_CHANNEL, () => publicationsClient.list())
  ipcMain.handle(PUBLICATIONS_CHANGE_CHANNEL, (_event, command?: unknown) =>
    publicationsClient.change(command),
  )

  const videoClient = createVideoClient({
    baseUrl,
    token,
    origin: () => rendererOrigin,
  })
  ipcMain.handle(VIDEO_STATUS_CHANNEL, () => videoClient.status())
  ipcMain.handle(VIDEO_SUITE_CHANNEL, (_event, action?: unknown) => videoClient.change(action))

  ipcMain.handle(VAULT_LIST_CHANNEL, () => vault.list())
  ipcMain.handle(VAULT_CHANGE_CHANNEL, (_event, command?: unknown) => vault.change(command))

  const memoryClient = createMemoryClient({
    baseUrl,
    token,
    origin: () => rendererOrigin,
  })
  ipcMain.handle(MEMORY_STATUS_CHANNEL, () => memoryClient.status())
  ipcMain.handle(MEMORY_CHANGE_CHANNEL, (_event, action?: unknown) => memoryClient.change(action))
  ipcMain.handle(MEMORY_ENTRIES_CHANNEL, (_event, request?: unknown) =>
    memoryClient.entries(request),
  )
  ipcMain.handle(MEMORY_OBSIDIAN_CHANNEL, (_event, folder?: unknown) =>
    memoryClient.setObsidianFolder(folder),
  )

  const providerSetupClient = createProviderSetupClient({
    baseUrl,
    token,
    origin: () => rendererOrigin,
  })
  ipcMain.handle(PROVIDER_SETUP_CHANNEL, () => providerSetupClient.status())
  ipcMain.handle(PROVIDER_SETUP_CHANGE_CHANNEL, (_event, command?: unknown) =>
    providerSetupClient.change(command),
  )

  const remoteClient = createRemoteClient({
    baseUrl,
    token,
    origin: () => rendererOrigin,
  })
  ipcMain.handle(REMOTE_STATUS_CHANNEL, () => remoteClient.status())
  ipcMain.handle(REMOTE_CHANGE_CHANNEL, (_event, command?: unknown) => remoteClient.change(command))

  guardWindowPermissions(session.defaultSession, rendererOrigin)
  const keeper = createBackground({
    filePath: join(app.getPath("userData"), "background-settings.json"),
    createTray: await trayFactory(),
    staysInDock: MAC,
    sleepBlocker: powerSaveBlocker,
    onLog: log,
  })
  background = keeper
  ipcMain.handle(BACKGROUND_SETTINGS_CHANNEL, () => keeper.state())
  ipcMain.handle(BACKGROUND_SETTINGS_CHANGE_CHANNEL, (_event, change?: unknown) =>
    keeper.change(change),
  )

  if (MAC) Menu.setApplicationMenu(Menu.buildFromTemplate(macMenu()))
  const window = createWindow(rendererUrl)
  mainWindow = window
  keeper.attach(window)

  const appUpdates = createAppUpdates({
    currentVersion: app.isPackaged ? app.getVersion() : "0.0.0",
    updater: app.isPackaged ? createUpdater() : undefined,
    onState: (state) => {
      if (!window.isDestroyed()) window.webContents.send(APP_UPDATE_STATE_CHANNEL, state)
    },
    quit: () => app.quit(),
    relaunch: () => app.relaunch(),
    ...(MAC ? { openPage: openExternalLink } : {}),
    onLog: log,
  })
  updates = appUpdates
  ipcMain.handle(APP_UPDATE_CHANNEL, (_event, action?: unknown) => appUpdates.run(action))

  // The embedded browser: a surface of this window, opened on demand (S5 a).
  browser = createBrowserHost({
    window,
    allowedOrigins: browserAllowlistFromEnv(),
    clients: profiles,
    onClientView: access.attach,
    onEvent: (event) => {
      logBrowserEvent(event)
      if (event.type !== "refused" || event.refusal.reason !== "origin_not_allowed") return
      if (!window.isDestroyed()) {
        window.webContents.send(BROWSER_BLOCKED_CHANNEL, event.refusal.origin)
      }
    },
    onPage: (url) => {
      if (window.isDestroyed()) return
      const network = url === undefined || isSignInPage(url) ? undefined : socialNetwork(url)
      window.webContents.send(BROWSER_NETWORK_CHANNEL, network ?? null)
    },
  })

  const capture = createBrowserCapture({
    host: () => browser,
    decode: nativeImage.createFromBuffer,
  })
  const agent = createBrowserAgent({
    host: () => browser,
    capture,
    onUse: (use) => {
      if (!window.isDestroyed()) window.webContents.send(BROWSER_AGENT_CHANNEL, use)
    },
  })
  // S5 c: the backend's four browser tools are served here, over the fork channel that already
  // carries the handshake, and the surface's own observations go back the same way.
  const service = createBrowserService({
    host: () => browser,
    agent,
    post: (message) => {
      const current = supervisor.current()
      if (current === undefined) throw new Error("the backend is not running")
      current.send(message)
    },
    pieceFiles: (clientId, piece) =>
      pieceFiles(app.getPath("userData"), lotesClient, clientId, piece),
    onLog: log,
  })
  browserService = service
  const serveBrowserCalls = (source: BackendHandle): void => {
    agent.release()
    browser?.fixPage(undefined)
    source.onMessage((message) => {
      void service.handle(message)
      void answerVaultRequest(message, vault)
        .then((answer) => {
          if (answer !== undefined) source.send(answer)
        })
        .catch(() => log("the backend left before it received a vault answer"))
      const fitted = answerImageFit(message, nativeImage.createFromBuffer)
      if (fitted === undefined) return
      try {
        source.send(fitted)
      } catch {
        log("the backend left before it received an image")
      }
    })
  }
  serveBrowserCalls(handle)

  // S5 a: the window chrome's way in — a toggle that opens the surface and closes it again. Fixed
  // named channels, one surface, and the same allowlist the agent tools go through: holding `open`
  // widens nothing, because the policy decides in the host for every document, whoever asked.
  const surface = createBrowserSurface({
    host: () => browser,
    startUrl: (clientId) =>
      clientId === undefined ? browserStartPageFromEnv() : profiles.startUrl(clientId),
    clientRefusal: profiles.refusal,
    onLog: log,
  })
  browserSurface = surface
  ipcMain.handle(BROWSER_OPEN_CHANNEL, (_event, url: unknown, clientId: unknown) =>
    surface.open(url, clientId),
  )
  ipcMain.handle(BROWSER_CLOSE_CHANNEL, (_event, byPerson?: unknown) => {
    if (byPerson === true) agent.personClosed()
    return surface.close()
  })
  ipcMain.handle(BROWSER_CAPTURE_CHANNEL, (_event, clientId: unknown) => capture(clientId))
  ipcMain.handle(BROWSER_STATUS_CHANNEL, () => surface.status())
  ipcMain.handle(BROWSER_BOUNDS_CHANNEL, (_event, bounds: unknown, clientId?: unknown) => {
    if (browser?.setBounds(bounds, clientId) === false) log("browser bounds refused")
  })

  // The launch hook: one URL, refused rather than retried, opened before anyone can ask. Unset,
  // nothing opens — no surface appears without a caller asking for it (S5 a).
  const firstBrowserUrl = process.env.AIVORA_BROWSER_URL
  if (firstBrowserUrl !== undefined && firstBrowserUrl.length > 0) {
    void openBrowser(firstBrowserUrl).then(
      (result) => {
        if (!result.ok) log(`browser did not open: ${result.refusal.message}`)
      },
      (error: unknown) => {
        log(`browser failed to open: ${messageOf(error)}`)
      },
    )
  }

  const reportPath = process.env.AIVORA_HARNESS_OUT
  if (reportPath !== undefined && reportPath.length > 0) {
    window.webContents.once("did-finish-load", () => {
      void runAcceptanceProbe({
        window,
        backend: handle,
        token: handle.token,
        rendererOrigin,
        reportPath,
        // The lane that runs a session says so: its submit is awaited until the row lands.
        live: process.env.AIVORA_HARNESS_MODE === "live",
        // The variable the backend starts its session from, read the way the backend reads it: a
        // non-blank command is a session, and its absence is a launch with nothing to prompt.
        sessionConfigured: (process.env.AIVORA_AGENT_COMMAND ?? "").trim().length > 0,
        log,
      })
    })
  }
}

app.on("window-all-closed", () => {
  app.quit()
})

app.on("before-quit", (event) => {
  background?.leave()

  // The surface's session is cleared before the app leaves, whether or not its window
  // was closed first. Idempotent, so a reissued quit is harmless.
  void closeBrowser()

  // Quitting must not outrun the teardown it schedules: `stop()` orders the backend to leave and
  // kills its process tree after a grace period, so the quit is cancelled and reissued once the child is
  // really gone. Without this, a backend that ignores the order would outlive the window.
  if (quitGuard.intercept(backend, () => app.quit())) event.preventDefault()
})

app.on("quit", () => updates?.installOnQuit())

app.on("activate", revealWindow)

app.on("second-instance", () => {
  if (mainWindow?.isDestroyed()) app.relaunch()
  else revealWindow()
})

if (process.platform === "win32") {
  app.setAppUserModelId(app.isPackaged ? APP_ID : process.execPath)
}

if (app.isPackaged && !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.whenReady().then(
    () => {
      void start().catch((error: unknown) => {
        failMain(error)
      })
    },
    (error: unknown) => {
      log(`app never became ready: ${messageOf(error)}`)
      // Nothing was started yet, so there is no child to stop.
      app.exit(1)
    },
  )
}
