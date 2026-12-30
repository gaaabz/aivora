/**
 * Desktop-only IPC channel names. Fixed strings, no dynamic channel construction.
 * The renderer never sees these: they are used by main and by the preload script.
 */
export const BACKEND_CONFIG_CHANNEL = "aivora:backend-config"

/**
 * S5 a: the three requests the window chrome can make of the embedded browser.
 *
 * One channel each, so the preload bridge's surface and the set of things main will answer for are
 * the same closed list. No channel carries a page's storage, cookies or typed fields. Besides its
 * answers, the renderer receives the origin of a blocked document, the social network of the page on
 * screen and, after a sign-in, the masked account main offers to save; a visible post reaches it only as the answer to one press of the person.
 */
export const BROWSER_OPEN_CHANNEL = "aivora:browser-open"
export const BROWSER_CLOSE_CHANNEL = "aivora:browser-close"
export const BROWSER_STATUS_CHANNEL = "aivora:browser-status"

export const BROWSER_BOUNDS_CHANNEL = "aivora:browser-bounds"
export const BROWSER_PROFILE_CHANNEL = "aivora:browser-profile"
export const BROWSER_BLOCKED_CHANNEL = "aivora:browser-blocked"
export const BROWSER_NETWORK_CHANNEL = "aivora:browser-network"
export const BROWSER_CAPTURE_CHANNEL = "aivora:browser-capture"
export const BROWSER_AGENT_CHANNEL = "aivora:browser-agent"
export const BROWSER_ACCESS_CHANNEL = "aivora:browser-access"
export const BROWSER_ACCESS_ANSWER_CHANNEL = "aivora:browser-access-answer"

/**
 * M4: the one channel that follows a live session, and the one main pushes its frames on.
 *
 * One channel for the subscription: the window asks main to follow the session, main — which holds
 * the only connection to the backend's event stream — answers whether the stream is open, and then
 * hands each frame over the same channel as it arrives. A live session never ends, so an answer
 * that waited for the end would never reach the window; the frames are the answer. Nothing here
 * carries a socket or a channel argument: the renderer names one request and receives one stream.
 */
export const SESSION_EVENTS_CHANNEL = "aivora:session-events"

/**
 * The one channel that ends it: the unsubscribe, and the whole of it.
 *
 * Main closes the stream it opened and delivers nothing more. Idempotent, because a window closing
 * and a window asking again are both ordinary ways for a subscription to be over.
 */
export const SESSION_UNSUBSCRIBE_CHANNEL = "aivora:session-unsubscribe"

/**
 * The one channel that sends a text to the running session.
 *
 * One channel for one request: the window hands main a string, main posts it to the backend's
 * prompt route with this launch's bearer and the renderer Origin, and answers the turn's own
 * outcome. There is no channel that carries a session id, a route or a socket: the renderer can
 * ask for exactly one thing, a text, and main decides where it goes.
 */
export const SESSION_PROMPT_CHANNEL = "aivora:session-prompt"

export const SESSION_INTERRUPT_CHANNEL = "aivora:session-interrupt"
export const SESSION_FORCE_STOP_CHANNEL = "aivora:session-force-stop"
export const SESSION_ARCHIVE_CHANNEL = "aivora:session-archive"
export const SESSION_DELETE_CHANNEL = "aivora:session-delete"
export const SESSION_REVEAL_CHANNEL = "aivora:session-reveal"
export const SESSION_QUEUE_CHANNEL = "aivora:session-queue"
export const SESSION_RESPOND_CHANNEL = "aivora:session-respond"

export const PROVIDERS_LIST_CHANNEL = "aivora:providers-list"
export const PROVIDERS_REFRESH_CHANNEL = "aivora:providers-refresh"
export const PROVIDERS_SETTINGS_GET_CHANNEL = "aivora:providers-settings-get"
export const PROVIDERS_SETTINGS_SET_CHANNEL = "aivora:providers-settings-set"

export const PROVIDER_SETUP_CHANNEL = "aivora:provider-setup"
export const PROVIDER_SETUP_CHANGE_CHANNEL = "aivora:provider-setup-change"

export const CLIENTS_LIST_CHANNEL = "aivora:clients-list"
export const CLIENTS_SAVE_CHANNEL = "aivora:clients-save"

export const CLIENT_FOLDER_CHANNEL = "aivora:client-folder"
export const CLIENT_FOLDER_FILL_CHANNEL = "aivora:client-folder-fill"
export const CLIENT_FOLDER_OPEN_CHANNEL = "aivora:client-folder-open"
export const FOLDER_CHOOSE_CHANNEL = "aivora:folder-choose"

export const LOTES_LIST_CHANNEL = "aivora:lotes-list"
export const LOTES_CHANGE_CHANNEL = "aivora:lotes-change"

export const TASKS_LIST_CHANNEL = "aivora:tasks-list"
export const TASKS_CHANGE_CHANNEL = "aivora:tasks-change"
export const PUBLICATIONS_LIST_CHANNEL = "aivora:publications-list"
export const PUBLICATIONS_CHANGE_CHANNEL = "aivora:publications-change"

export const MEDIA_READ_CHANNEL = "aivora:media-read"

export const VAULT_LIST_CHANNEL = "aivora:vault-list"
export const VAULT_CHANGE_CHANNEL = "aivora:vault-change"
export const MEMORY_STATUS_CHANNEL = "aivora:memory-status"
export const MEMORY_CHANGE_CHANNEL = "aivora:memory-change"
export const MEMORY_ENTRIES_CHANNEL = "aivora:memory-entries"
export const MEMORY_OBSIDIAN_CHANNEL = "aivora:memory-obsidian"

export const VIDEO_STATUS_CHANNEL = "aivora:video-status"
export const VIDEO_SUITE_CHANNEL = "aivora:video-suite"

export const BACKGROUND_SETTINGS_CHANNEL = "aivora:background-settings"
export const BACKGROUND_SETTINGS_CHANGE_CHANNEL = "aivora:background-settings-change"

export const REMOTE_STATUS_CHANNEL = "aivora:remote-status"
export const REMOTE_CHANGE_CHANNEL = "aivora:remote-change"

export const APP_UPDATE_CHANNEL = "aivora:app-update"
export const APP_UPDATE_STATE_CHANNEL = "aivora:app-update-state"
