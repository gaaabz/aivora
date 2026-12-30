/**
 * Shared TypeScript types for the Aivora workspace (types only, no runtime code).
 *
 * These describe the boundaries M1 puts in place:
 *  - `main -> backend`  : the fork IPC channel carrying the backend's startup handshake,
 *  - `main -> renderer` : the closed preload bridge,
 *  - `renderer -> backend`: the loopback HTTP contract.
 *
 * The harness's capability shapes (`docs/HARNESS-CONTRACT.md` §1) live in `./capability.ts`,
 * the audit record set (§7) in `./audit.ts`, the tool-call permission decision (§1.2, §3)
 * in `./permission.ts`, the ACP session boundary with its limits (§2, §8) in
 * `./agent-session.ts`, and the team, its delegation and the completion report (§2 of the
 * agency-director spec) in `./team.ts`. The skills that spec's S3 adds — a markdown document, the
 * digest the harness computes over it, and the load that is verified before it is handed out —
 * live in `./skill.ts`. The embedded browser's four agent tools and the channel between main and
 * the backend (S5 c) live in `./browser.ts`, and its window-chrome surface — the three methods the
 * renderer holds, and nothing of the page (S5 a) — in `./browser-surface.ts`.
 */

import type { BrowserCallMessage } from "./browser.ts"
import type { BrowserBridge } from "./browser-surface.ts"
import type { ImageFitCall } from "./media.ts"
import type { VaultRequest } from "./vault.ts"

export type {
  ApprovalDecision,
  ApprovalOption,
  ApprovalRequestItem,
  ApprovalRequestKind,
  AssistantMessageItem,
  BooleanModelOptionDescriptor,
  CommandExecutionItem,
  CompactionItem,
  ContextUsage,
  DynamicToolItem,
  ErrorItem,
  FailureClass,
  FailureCopyKey,
  FileChangeItem,
  FileSearchItem,
  FullAccessOverride,
  HandoffItem,
  HandoffStrategy,
  InteractionMode,
  ItemDeltaEvent,
  ItemStatus,
  ItemUpsertedEvent,
  LimitsUpdatedEvent,
  ModelOptionChoice,
  ModelOptionDescriptor,
  ModelOptionValue,
  ModelSelection,
  ModelSwitch,
  ModelUpdateRequired,
  ParsedProviderEvent,
  ProposedPlanItem,
  ProviderAuthStatus,
  ProviderCompatibility,
  ProviderEvent,
  ProviderEventParseErrorCode,
  ProviderEventType,
  ProviderFailure,
  ProviderHealth,
  ProviderId,
  ProviderModel,
  ProviderRun,
  ProviderStatus,
  ProviderStatusEvent,
  ProviderUsage,
  ReasoningItem,
  RequestResolution,
  RequestResolvedEvent,
  RetryInfo,
  RunInterruptRequestItem,
  RunInterruptResultItem,
  RunStatus,
  RuntimeMode,
  RunUpdatedEvent,
  SelectModelOptionDescriptor,
  SystemNoticeItem,
  SystemNoticeLevel,
  TodoListItem,
  TodoStep,
  TodoStepStatus,
  TurnItem,
  TurnItemBase,
  TurnItemType,
  UsageCost,
  UsageLimitStatus,
  UsageLimitWindow,
  UsageUpdatedEvent,
  UserInputAnswers,
  UserInputIntent,
  UserInputRequestItem,
  UserMessageAttachment,
  UserMessageItem,
  UserQuestion,
  UserQuestionOption,
  WebSearchItem,
  WebSearchResult,
} from "./agent-provider.ts"
export {
  ASK_PERSON_TOOL,
  applyItemDelta,
  describeFailure,
  FAILURE_MESSAGE_MAX_LENGTH,
  isTerminalItemStatus,
  isTerminalRunStatus,
  ProviderEventParseError,
  parseProviderEvent,
  SESSION_ATTACHMENTS_PATH,
} from "./agent-provider.ts"
export type {
  AcpCost,
  AcpErrorResponse,
  AcpMessage,
  AcpNotification,
  AcpProtocolError,
  AcpRequest,
  AcpRequestId,
  AcpStopReason,
  AcpSuccessResponse,
  AcpSynthesis,
  AcpTokenUsage,
  SessionBudget,
  SessionEnd,
  SessionEndReason,
  SessionRefusal,
  SessionRefusalCode,
  SessionState,
  SessionUsage,
  TurnResult,
} from "./agent-session.ts"
export type {
  AppUpdateAction,
  AppUpdateBridge,
  AppUpdateNotes,
  AppUpdateState,
  AppUpdateStatus,
} from "./app-update.ts"
export { APP_UPDATE_ACTIONS, isAppUpdateAction, RELEASES_URL } from "./app-update.ts"
export type {
  AuditCapabilityConsentRecord,
  AuditCapabilityTransitionRecord,
  AuditCompletionRecord,
  AuditDelegationRecord,
  AuditEvent,
  AuditRecord,
  AuditRecordInput,
  AuditSecretResolveRecord,
  AuditSessionEndRecord,
  AuditSessionLimitRecord,
  AuditSessionStartRecord,
  AuditSkillLoadRecord,
  AuditToolCallRecord,
  AuditWebviewNavigateRecord,
  AuditWebviewRefusedRecord,
  SecretResolutionOutcome,
  SessionLimitName,
  SessionOutcome,
  ToolCallResultStatus,
} from "./audit.ts"
export type {
  BackgroundBridge,
  BackgroundSettings,
  BackgroundState,
} from "./background-settings.ts"
export type {
  BrandAction,
  BrandCommand,
  BrandDraft,
  BrandEvidence,
  BrandFont,
  BrandItem,
  BrandKind,
  BrandParseResult,
  BrandPost,
  BrandProposal,
  BrandReference,
  BrandRefusalCode,
  BrandSheet,
  BrandValue,
  BrandVersion,
  FontRole,
  LayoutTopic,
  PostOutcome,
  ReferenceSource,
} from "./brand.ts"
export {
  BRAND_FONTS_PATH,
  BRAND_KINDS,
  BRAND_LIMITS,
  BRAND_PATH,
  BRAND_POSTS_PATH,
  BRAND_REFUSALS,
  FONT_ROLES,
  isBrandKind,
  isFontFamily,
  isSubstituteFont,
  LAYOUT_TOPICS,
  MEASURE_COLORS_TOOL,
  POST_OUTCOMES,
  PROPOSE_BRAND_TOOL,
  parseBrandCommand,
  parseBrandDraft,
  parseBrandEvidence,
  parseBrandFonts,
  parseBrandItems,
  parseBrandPost,
  parseBrandProposals,
  parseBrandSheet,
  parseBrandValue,
  parseDoubts,
  READ_BRAND_TOOL,
  REFERENCE_SOURCES,
} from "./brand.ts"
export type {
  BrowserAgentAction,
  BrowserAgentArguments,
  BrowserAgentLook,
  BrowserAgentPage,
  BrowserAgentResult,
  BrowserAgentTarget,
  BrowserCallMessage,
  BrowserChannelEvent,
  BrowserClickArguments,
  BrowserClickResult,
  BrowserDeniedCode,
  BrowserDialogsResult,
  BrowserEventMessage,
  BrowserNavigateArguments,
  BrowserNavigateResult,
  BrowserOperation,
  BrowserOperationRefusal,
  BrowserOperationResult,
  BrowserOutcome,
  BrowserPageDialog,
  BrowserPicture,
  BrowserPictureResult,
  BrowserPoint,
  BrowserPointResult,
  BrowserReadTextArguments,
  BrowserReadTextResult,
  BrowserRefOperation,
  BrowserRefResult,
  BrowserRefusalReason,
  BrowserResultMessage,
  BrowserSnapshotNode,
  BrowserSnapshotResult,
  BrowserToolId,
  BrowserToolOutcome,
  BrowserToolRefusal,
  BrowserToolResult,
  BrowserTypeArguments,
  BrowserTypeResult,
  MainMessage,
  UntrustedPagePicture,
  UntrustedPageSnapshot,
  UntrustedPageText,
} from "./browser.ts"
export type {
  BrowserProfileCommand,
  BrowserProfileOperation,
  BrowserProfileOutcome,
  BrowserProfileStatus,
} from "./browser-profile.ts"
export {
  CHAT_BROWSER_TOOLS,
  META_ORIGINS,
  META_START_URL,
  parseBrowserProfileCommand,
  TIKTOK_ORIGINS,
  TIKTOK_START_URL,
} from "./browser-profile.ts"
export type {
  BrowserAccessAnswer,
  BrowserAccessOffer,
  BrowserAccessOutcome,
  BrowserAgentUse,
  BrowserBridge,
  BrowserOpenOutcome,
  BrowserRequest,
  BrowserSurfaceRefusal,
  BrowserSurfaceRefusalCode,
  BrowserViewBounds,
  BrowserViewStatus,
  CapturedPost,
  CaptureGap,
  CaptureOutcome,
} from "./browser-surface.ts"
export type {
  AgentContextPermission,
  CapabilityIntegrity,
  CapabilityKind,
  CapabilityManifest,
  CapabilityPermissions,
  CapabilityPlatform,
  CapabilityProvenance,
  CapabilityRefusal,
  CapabilityRefusalCode,
  CapabilityRegistration,
  CapabilityRuntime,
  CapabilityState,
  CapabilityTransition,
  CapabilityTransitionActor,
  CapabilityTransitionOutcome,
  CapabilityTransitionRequest,
  CapabilityUpdates,
  CapabilityVerificationOutcome,
  RegisteredCapability,
  UpdateChannel,
  VerifiedCapability,
} from "./capability.ts"
export type {
  Client,
  ClientDraft,
  ClientParseResult,
  ClientsBridge,
  ClientsOutcome,
  ClientsRefusalCode,
} from "./client.ts"
export {
  CLIENT_LIMITS,
  isAccentColor,
  isClientId,
  parseClientDraft,
  parseClients,
} from "./client.ts"
export {
  CLIENT_FOLDERS_PATH,
  type ClientFolderBridge,
  type ClientFolderCommand,
  type ClientFolderOutcome,
  type ClientFolderPlace,
  type ClientFolderStatus,
  type FolderPlaceOutcome,
  type FolderRefusal,
  type OpenFolderOutcome,
  parseClientFolderCommand,
} from "./client-folder.ts"
export {
  DICTATION_PATH,
  DICTATION_RATE,
  DICTATION_SECONDS,
  MAX_DICTATION_BYTES,
} from "./dictation.ts"
export {
  type AudioFile,
  type AudioFormat,
  audioFormat,
  type ConversionProgress,
  FILE_HEAD_BYTES,
  type FileSource,
  type ImportedFile,
  isHeic,
  isMov,
  isWebUrl,
  LIBRARY_FILES_PATH,
  LIBRARY_LIMITS,
  LIBRARY_PATH,
  LIBRARY_PHOTO_PATH,
  LIBRARY_REFUSALS,
  LIST_IMPORTS_TOOL,
  LIST_WEB_IMAGES_TOOL,
  type LibraryFile,
  type LibraryRefusalCode,
  type LibraryRemoval,
  mediaName,
  PREPARE_PIECE_TOOL,
  parseImportedFiles,
  SAVE_ATTACHMENT_TOOL,
  SAVE_WEB_IMAGE_TOOL,
  VIEW_IMAGE_TOOL,
  type WebOrigin,
} from "./library.ts"
export type {
  Lote,
  LoteActor,
  LoteCommand,
  LoteParseFailure,
  LoteParseResult,
  LotesBridge,
  LotesOutcome,
  LotesRefusalCode,
  LotesSnapshot,
  MediaMime,
  MetaOutcome,
  NewPiece,
  PersonLoteCommand,
  Piece,
  PieceCommand,
  PieceContent,
  PieceFormat,
  PieceMedia,
  PieceMediaFile,
  PieceNetwork,
  PiecePart,
  PieceSchedule,
  PieceStatus,
  PublicationEvidence,
} from "./lote.ts"
export {
  approvedPartsOf,
  EDITABLE_STATUSES,
  isEditableStatus,
  isMediaId,
  keptApprovals,
  LOTE_LIMITS,
  LOTES_BACKEND_REFUSALS,
  lacksMedia,
  MEDIA_FILES,
  MISSING_MEDIA_MESSAGE,
  PIECE_FORMATS,
  PIECE_NETWORKS,
  PIECE_PARTS,
  PIECE_STATUSES,
  parseEvidence,
  parseLoteCommand,
  parseLotesSnapshot,
  parsePieceContent,
  parsePieceMedia,
  parsePieceSchedule,
  pendingParts,
  SAVE_LOTE_TOOL,
  scheduleInstant,
  withMediaVersion,
} from "./lote.ts"
export type {
  ImageFitCall,
  ImageFitResult,
  ImageSize,
  MediaBridge,
  MediaOutcome,
  MediaTarget,
  StoredMime,
} from "./media.ts"
export {
  CREATE_DESIGN_TOOL,
  GENERATE_IMAGE_TOOL,
  IMAGE_SIZES,
  mediaPath,
  parseMediaTarget,
} from "./media.ts"
export type {
  MemoryAction,
  MemoryBridge,
  MemoryEntriesOutcome,
  MemoryEntriesRequest,
  MemoryEntry,
  MemoryEntryKind,
  MemoryEntryRef,
  MemoryLesson,
  MemoryLessonEdit,
  MemoryLessonRef,
  MemoryOutcome,
  MemoryState,
  MemoryStatus,
  MemoryTask,
} from "./memory.ts"
export {
  isMemoryAction,
  MAX_MEMORY_QUERY_LENGTH,
  MEMORY_LESSON_LIMITS,
  parseMemoryEntriesRequest,
} from "./memory.ts"
export type { MetaAddress, MetaPage } from "./meta-page.ts"
export {
  isSecurityText,
  META_BUSINESS_ORIGIN,
  parseMetaAddress,
  parseMetaPage,
  parsePageName,
  plannerUrl,
} from "./meta-page.ts"
export type {
  PermissionDeniedBody,
  PermissionDeniedError,
  PermissionRefusal,
  ToolCallGrant,
  ToolCallHttpRequest,
  ToolCallMissingGrant,
  ToolCallRequest,
  ToolCallTarget,
} from "./permission.ts"
export type {
  DocumentPicture,
  PromptAttachment,
  PromptAttachmentMimeType,
  PromptDocument,
} from "./prompt-attachment.ts"
export {
  base64Size,
  DOCUMENT_LIMITS,
  isBase64,
  PDF_TYPE,
  parsePromptDocument,
  picturesSize,
  WORD_TYPE,
} from "./prompt-attachment.ts"
export type {
  CommandProvider,
  FileTarget,
  MentionCommand,
  MentionFile,
  MentionFiles,
  PromptPart,
  PromptReference,
  ReferenceTarget,
} from "./prompt-reference.ts"
export {
  isCommandName,
  MENTION_COMMANDS_PATH,
  MENTION_FILES_PATH,
  parsePromptReferences,
  REFERENCE_LIMITS,
  splitReferences,
  usedReferences,
} from "./prompt-reference.ts"
export type {
  ProviderCustomModel,
  ProviderEnvironmentVariable,
  ProviderInstanceConfig,
  ProviderInstanceDriverConfig,
  ProviderInstanceId,
  ProviderInstanceMutation,
  ProviderSecrets,
  ProviderSettings,
  ProviderSettingsEntry,
  ProviderSettingsParseResult,
  ProviderSettingsProviderId,
} from "./provider-settings.ts"
export {
  ACCENT_COLOR_PATTERN,
  DEFAULT_PROVIDER_INSTANCE_IDS,
  deriveProviderInstanceId,
  humanizeProviderInstanceId,
  isDefaultProviderInstanceId,
  isProviderInstanceId,
  PROVIDER_INSTANCE_ID_MAX_LENGTH,
  PROVIDER_INSTANCE_ID_PATTERN,
  PROVIDER_SETTINGS_LIMITS,
  PROVIDER_SETTINGS_PROVIDER_IDS,
  parseProviderInstanceMutation,
  parseProviderSecrets,
  parseProviderSettings,
  providerInstanceIdError,
  resolveProviderInstanceDisplayName,
  validAccentColor,
} from "./provider-settings.ts"
export type {
  ProviderSetup,
  ProviderSetupBridge,
  ProviderSetupCommand,
  ProviderSetupOutcome,
  ProviderSetupState,
  ProviderSetupTask,
} from "./provider-setup.ts"
export { PROVIDER_CODE_MAX_LENGTH, parseProviderSetupCommand } from "./provider-setup.ts"
export type {
  ClientAccounts,
  Publication,
  PublicationCommand,
  PublicationMode,
  PublicationParseResult,
  PublicationRequest,
  PublicationStatus,
  PublicationStep,
  PublicationsBridge,
  PublicationsOutcome,
  PublicationsRefusalCode,
} from "./publication.ts"
export {
  PUBLICATION_LIMITS,
  PUBLICATION_PAGE,
  PUBLICATIONS_BACKEND_REFUSALS,
  parsePublicationCommand,
  parsePublications,
  pieceCaption,
  publicationAccount,
  publicationMode,
  publicationProblem,
} from "./publication.ts"
export type {
  RemoteBridge,
  RemoteCode,
  RemoteCommand,
  RemoteCommandParse,
  RemoteDevice,
  RemoteGrant,
  RemoteOutcome,
  RemotePairing,
  RemotePermission,
  RemoteSession,
  RemoteStatus,
  RemoteTailscale,
} from "./remote.ts"
export {
  IDEMPOTENCY_HEADER,
  parseRemoteCommand,
  REMOTE_KEY_ITEM,
  REMOTE_MEDIA_PATH,
  REMOTE_MEDIA_TICKET_PATH,
  REMOTE_NAME_LENGTH,
  REMOTE_PAGE_PATH,
  REMOTE_PAIR_PATH,
  REMOTE_PATH,
  REMOTE_SESSION_PATH,
} from "./remote.ts"
export type {
  Routine,
  RoutineCommand,
  RoutineContent,
  RoutineOutcome,
  RoutineResult,
} from "./routine.ts"
export {
  lastSlot,
  parseRoutineCommand,
  parseRoutines,
  ROUTINE_LIMITS,
  ROUTINES_PATH,
} from "./routine.ts"
export type { SearchFields } from "./search-ranking.ts"
export { normalizeSearchText, rankMatches } from "./search-ranking.ts"
export type { SessionThreadSummary } from "./session-thread.ts"
export { EMPTY_THREAD_ID, isSessionThreadId, MAIN_THREAD_ID } from "./session-thread.ts"
export type {
  LoadedSkillDocument,
  RegisteredSkill,
  SkillCatalogEntry,
  SkillLoad,
  SkillLoadRequest,
  SkillRefusal,
  SkillRefusalCode,
  SkillRegistration,
  TeamSkillsOutcome,
} from "./skill.ts"
export type { SocialNetwork } from "./social-post.ts"
export { postLink, SOCIAL_NETWORKS, socialNetwork } from "./social-post.ts"
export type {
  Task,
  TaskActor,
  TaskCommand,
  TaskContent,
  TaskEvent,
  TaskEventKind,
  TaskParseFailure,
  TaskParseResult,
  TaskPriority,
  TaskStatus,
  TasksBridge,
  TasksOutcome,
  TasksRefusalCode,
} from "./task.ts"
export {
  isTaskDone,
  parseTaskCommand,
  parseTaskContent,
  parseTasks,
  TASK_EVENT_KINDS,
  TASK_LIMITS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASKS_BACKEND_REFUSALS,
  taskPriority,
  taskStatus,
} from "./task.ts"
export type {
  AcceptedDelegation,
  CompletionEvidence,
  CompletionRefusal,
  CompletionRefusalCode,
  DelegationAcceptance,
  DelegationRecord,
  DelegationRefusal,
  DelegationRefusalCode,
  DelegationRequest,
  DelegationState,
  DirectorDefinition,
  DirectorDirectiveRef,
  TeamManifest,
  TeamRefusal,
  TeamRefusalCode,
  TeamWorker,
  WorkerCompletion,
  WorkerDomain,
  WorkerOutcome,
  WorkerSkillRef,
} from "./team.ts"
export type {
  VaultAccess,
  VaultAnswer,
  VaultBridge,
  VaultCommand,
  VaultConsumerPurpose,
  VaultDenial,
  VaultEntry,
  VaultEntryState,
  VaultOutcome,
  VaultParseResult,
  VaultPurpose,
  VaultRefusalCode,
  VaultRequest,
  VaultResolution,
  VaultSecretDraft,
  VaultSnapshot,
} from "./vault.ts"
export {
  isVaultConsumerPurpose,
  isVaultName,
  isVaultPurpose,
  parseVaultCommand,
  VAULT_LIMITS,
  VAULT_PURPOSES,
} from "./vault.ts"
export type {
  InstallablePart,
  InstallRequest,
  SuitePart,
  VideoBridge,
  VideoDownload,
  VideoInstallState,
  VideoJob,
  VideoJobStage,
  VideoOutcome,
  VideoStatus,
  VideoSuiteAction,
} from "./video.ts"
export {
  CORRECT_TRANSCRIPT_TOOL,
  CREATE_VIDEO_TOOL,
  EDIT_VIDEO_TOOL,
  isVideoSuiteAction,
  PART_SYSTEMS,
  SUITE_PARTS,
  suitePart,
  TRANSCRIBE_VIDEO_TOOL,
  VIDEO_SIZE,
  VIEW_VIDEO_TOOL,
} from "./video.ts"

/** Loopback configuration handed to the renderer through the preload bridge. */
export interface BackendConfig {
  /** Base URL of the backend, e.g. `http://127.0.0.1:43871`. Always loopback. */
  readonly baseUrl: string
  /** Bearer token generated fresh for this launch. Never written to disk. */
  readonly token: string
}

/**
 * The only thing preload exposes on `window.aivora`. No `ipcRenderer`, no channel
 * passthrough, no dynamic channel names: one closed getter for the loopback configuration, and the
 * browser's three named methods (`./browser-surface.ts`).
 */
export interface AivoraBridge {
  getBackendConfig(): Promise<BackendConfig>
  /** S5 a: opening the embedded browser from the window chrome, and closing it again. */
  readonly browser: BrowserBridge
}

/** Body of `GET /healthz` on success. Exact string, used by the acceptance harness. */
export type HealthzBody = "pong"

/** Message the backend sends to main once it is listening on its ephemeral port. */
export interface BackendReadyMessage {
  readonly type: "ready"
  readonly port: number
}

/** Message the backend sends to main when it cannot start. */
export interface BackendFailureMessage {
  readonly type: "failed"
  readonly message: string
}

/**
 * Everything the backend sends to main over the fork IPC channel: the startup handshake, and the
 * browser calls of S5 c (`./browser.ts`). Main answers a call with `MainMessage`'s
 * `browser.result` and never with a channel of its own.
 */
export type BackendMessage =
  | BackendReadyMessage
  | BackendFailureMessage
  | BrowserCallMessage
  | ImageFitCall
  | VaultRequest
