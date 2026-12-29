import {
  type Client,
  type PromptReference,
  type ProviderId,
  type ProviderStatus,
  type SessionThreadSummary,
  usedReferences,
} from "@aivora/contracts"
import { ArrowUp, ChevronDown, Paperclip } from "lucide-react"
import type { JSX } from "react"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"

import { ClientPicker } from "@/clients/client-picker"
import { useClients } from "@/clients/clients-context"
import {
  PromptInput,
  PromptInputAttachment,
  PromptInputAttachments,
  PromptInputBody,
  PromptInputButton,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  usePromptInputAttachments,
} from "@/components/ai-elements/prompt-input"
import { Button } from "@/components/ui/button"
import { useActiveConversation } from "@/layout/conversation-context"
import { useTouch } from "@/lib/use-media"
import { cn } from "@/lib/utils"
import { offerPhotos } from "@/media/library-api"
import { useTasks } from "@/tasks/tasks-context"
import { PastedKeyDialog } from "@/vault/pasted-key-dialog"
import { findPastedKeys, withoutKey } from "@/vault/pasted-keys"
import { changeWindowVault } from "@/vault/vault-model"

import {
  ASK_ATTACHMENTS_MESSAGE,
  ASK_CLOSED_PLACEHOLDER,
  ASK_HINT,
  ASK_LOST_MESSAGE,
  ASK_OTHER_PLACEHOLDER,
  ASK_WAIT_PLACEHOLDER,
  ATTACHED_CARD,
  AttachedQuestion,
} from "./agent-question"
import { primaryLabel } from "./ask-state"
import { AttachmentThread } from "./attachment-tile"
import { type ComposerFile, picturesOf } from "./attachments"
import { useComposerMenu } from "./composer-menu"
import type { AppCommand } from "./composer-menu-model"
import { type ComposerSlots, openSlot, slotEffects, waitingChat } from "./composer-slots"
import { type ComposerStatus, IDLE, newThreadId, submitComposer } from "./composer-submit"
import { ContextMeter } from "./context-meter"
import { DictationButton } from "./dictation/dictation-button"
import { appended } from "./dictation/transcribe"
import { useDictation } from "./dictation/use-dictation"
import {
  currentPlatform,
  type DispatchMode,
  hasDispatchModifier,
  modifierLabel,
  resolveComposerDispatchMode,
  submitLabel,
  submitTooltip,
} from "./dispatch-mode"
import { ChatDocuments, type ReadFile, withDocuments } from "./documents/chat-documents"
import {
  type BannerAction,
  ErrorBanner,
  ErrorBannerView,
  latestRunError,
  rejectsModel,
} from "./error-banner"
import { lastStartedRunOrigin } from "./handoff-model"
import { DICTATION_GOES_ON, InstallRequestCard } from "./install-request"
import { BrandFiles } from "./live-brand"
import { sentMessage, useLiveChat } from "./live-chat"
import { liveThreadId } from "./live-session"
import { sendableOptions } from "./model-options"
import {
  alternativeModel,
  type ChatSelection,
  findProviderModel,
  modelSelectionStore,
  NO_PROVIDER_MESSAGE,
  PROVIDERS_UNREADABLE_MESSAGE,
  resolveSelection,
  selectModel,
  setOption,
  type ThreadLock,
  threadSwitchLock,
  unavailableModelText,
} from "./model-picker"
import { RuntimeModeChip } from "./model-picker-footer"
import { ModelPicker, ModelPickerEmpty } from "./model-picker-view"
import { focusComposer, NEW_THREAD_KEY, useNewChat, useStartChat } from "./new-chat-context"
import { PhonePhotos } from "./phone-photos"
import { ProviderBanner } from "./provider-banner"
import type { ProviderState } from "./provider-state"
import { useProviders } from "./providers"
import { QueueControlView } from "./queue-control"
import { RunStopNotice } from "./run-stop-notice"
import { DEFAULT_RUNTIME_MODE } from "./runtime-modes"
import { SaveToLibrary } from "./save-to-library"
import { canSend, type PromptTurn, readPromptBridge } from "./send"
import { StopButton } from "./stop-button"
import { type AgentAsk, pendingQuestion, useAgentAsk } from "./use-agent-ask"
import {
  beginQueueEdit,
  cancelQueueEdit,
  type QueuedRun,
  type QueueEdit,
  type StopPhase,
  type TurnControls,
  type TurnSource,
  useTurnControls,
  useTurnSource,
} from "./use-turn-controls"

export const COMPOSER_HINT =
  "Enter envía · Shift + Enter salto de línea · @ menciona archivos · / skills y comandos"

export function composerPlaceholder(client: Client | null): string {
  return client === null ? "Pide algo…" : `Pide algo para ${client.name}…`
}

export function conversationClient(
  thread: SessionThreadSummary | undefined,
  clients: readonly Client[],
  picked: Client | null,
): Client | null {
  if (thread === undefined) return picked
  return clients.find((client) => client.id === thread.clientId) ?? null
}

export interface ComposerPickActions {
  readonly pickClient: (id: string) => void
  readonly setActiveConversationId: (id: string | null) => void
}

export function composerPickHandler({
  pickClient,
  setActiveConversationId,
}: ComposerPickActions): (id: string) => void {
  return (id) => {
    pickClient(id)
    setActiveConversationId(null)
  }
}

function AttachButton(): JSX.Element {
  const attachments = usePromptInputAttachments()
  return (
    <PromptInputButton
      title="Adjuntar"
      aria-label="Adjuntar"
      onClick={attachments.openFileDialog}
      className="size-8 rounded-lg text-(--ink-200) hover:bg-surface-hover"
    >
      <Paperclip strokeWidth={1.8} aria-hidden="true" className="size-4" />
    </PromptInputButton>
  )
}

function AttachmentsRow({
  client,
  answering,
}: {
  readonly client: Client | null
  readonly answering: boolean
}): JSX.Element | null {
  const attachments = usePromptInputAttachments()
  if (attachments.files.length === 0) return null
  return (
    <PromptInputHeader className="px-3 pt-3 pb-0">
      <PromptInputAttachments className="p-0">
        {(file) => <PromptInputAttachment data={file} />}
      </PromptInputAttachments>
      {client === null ? null : <SaveToLibrary key={client.id} client={client} />}
      {answering ? <p className="m-0 text-xs text-(--ink-200)">{ASK_ATTACHMENTS_MESSAGE}</p> : null}
    </PromptInputHeader>
  )
}

export interface ComposerTurnProps {
  readonly running: boolean
  readonly supportsSteer: boolean
  readonly queueHeld: boolean
  readonly editingQueued: boolean
  readonly saving: boolean
  readonly stopPhase: StopPhase
  readonly backgroundWork?: boolean
  readonly onStop: () => void
  readonly onResume: () => void
  readonly meter?: JSX.Element | null
}

const NOT_SENT = "the message was not sent"
export const EDIT_ATTACHMENTS_MESSAGE =
  "No se pueden añadir adjuntos al editar un mensaje en cola. Quítalos para guardar el cambio."

export interface ComposerPicker {
  readonly providers: readonly ProviderStatus[]
  readonly selection: ChatSelection
  readonly lock: ThreadLock | null
  readonly onChange: (selection: ChatSelection) => void
}

export function promptTurn(
  selection: ChatSelection,
  providers: readonly ProviderStatus[],
): PromptTurn {
  const found = findProviderModel(providers, selection)
  return {
    providerId: selection.providerId,
    ...(selection.instanceId === undefined || selection.instanceId === selection.providerId
      ? {}
      : { instanceId: selection.instanceId }),
    model: selection.model,
    options: found === undefined ? [] : sendableOptions(found.model, selection.options),
    runtimeMode: selection.runtimeMode,
    interactionMode: selection.interactionMode,
  }
}

export interface ComposerThreadLockInput {
  readonly state: ProviderState
  readonly live: boolean
  readonly selection: ChatSelection | null
  readonly providers: readonly ProviderStatus[]
}

export function composerThreadLock(input: ComposerThreadLockInput): ThreadLock | null {
  if (input.selection === null) return null
  const origin = lastStartedRunOrigin(input.state)
  if (origin === undefined) return null
  const originInstanceId = origin.instanceId ?? origin.providerId
  const originStatus = input.providers.find((provider) => provider.instanceId === originInstanceId)
  return threadSwitchLock({
    hasMessages: input.state.items.length > 0,
    selection: input.selection,
    providers: input.providers,
    ...(input.live && originStatus?.supportsProviderSwitching !== undefined
      ? { sessionSupportsSwitching: originStatus.supportsProviderSwitching }
      : {}),
    originProviderId: origin.providerId,
    originInstanceId,
  })
}

export interface ComposerViewProps {
  readonly picker?: ComposerPicker
  readonly blockedReason?: string
  readonly draft: string
  readonly client: Client | null
  readonly clients: readonly Client[]
  readonly status: ComposerStatus
  readonly references?: readonly PromptReference[]
  readonly onDraft: (text: string, references?: readonly PromptReference[]) => void
  readonly onSubmit: (
    text: string,
    files: readonly ComposerFile[],
    mode: DispatchMode,
  ) => Promise<boolean>
  readonly onPickClient: (id: string) => void
  readonly onCreateClient?: () => void
  readonly onNewChat?: () => void
  readonly turn?: ComposerTurnProps
  readonly platform?: string
  readonly hidden?: boolean
  readonly ask?: AgentAsk | null
}

const NO_REFERENCES: readonly PromptReference[] = []
const COMMAND_BUTTONS: Readonly<Record<Exclude<AppCommand, "new-chat">, string>> = {
  model: '[data-slot-name="model-picker-open"]',
  attach: 'button[aria-label="Adjuntar"]',
}

interface PastedWarning {
  readonly text: string
  readonly answer: (send: boolean) => void
}

export function ComposerView({
  picker,
  blockedReason,
  draft,
  client,
  clients,
  status,
  references = NO_REFERENCES,
  onDraft,
  onSubmit,
  onPickClient,
  onCreateClient,
  onNewChat,
  turn,
  platform,
  hidden = false,
  ask = null,
}: ComposerViewProps): JSX.Element {
  const touch = useTouch()
  const modifier = useRef(false)
  const [warning, setWarning] = useState<PastedWarning | null>(null)
  const [converting, setConverting] = useState(false)
  const [reading, setReading] = useState(false)
  const [read, setRead] = useState<readonly ReadFile[]>([])
  const sending = status.kind === "sending" || turn?.saving === true
  const running = turn?.running ?? false
  const supportsSteer = turn?.supportsSteer ?? false
  const draftEmpty = !canSend(draft)
  const resumable = turn?.queueHeld === true && draftEmpty && !running
  const armed =
    ask === null
      ? (!draftEmpty || resumable) &&
        !sending &&
        !converting &&
        !reading &&
        blockedReason === undefined
      : ask.answerable && !ask.isResponding
  const guarding = turn?.stopPhase === "landed"
  const showStop = running && draftEmpty && turn?.editingQueued !== true
  const baseMode = resolveComposerDispatchMode({ running, supportsSteer })
  const { browser, install } = ask?.questions[0] ?? {}
  const waitsForPerson = browser !== undefined || install !== undefined
  const write = ask === null ? onDraft : ask.onOther
  const dictation = useDictation(!hidden, (text) =>
    write(appended(ask === null ? draft : ask.text, text)),
  )
  const label = submitLabel({
    mode: baseMode,
    running,
    editingQueued: turn?.editingQueued ?? false,
    queueHeld: turn?.queueHeld ?? false,
    draftEmpty,
  })
  const tooltip = submitTooltip({
    label,
    running: running && turn?.editingQueued !== true,
    supportsSteer,
    modifierLabel: modifierLabel(platform),
    status: sending
      ? turn?.editingQueued === true
        ? "Actualizando mensaje en cola"
        : "Enviando mensaje"
      : undefined,
  })
  const line = hidden
    ? null
    : dictation.error !== undefined
      ? ({ kind: "refused", text: dictation.error } as const)
      : status.kind === "note" || status.kind === "refused"
        ? status
        : blockedReason !== undefined && blockedReason !== ""
          ? ({ kind: "refused", text: blockedReason } as const)
          : null
  const provider = picker?.providers.find(
    (entry) => entry.instanceId === (picker.selection.instanceId ?? picker.selection.providerId),
  )
  const root = useRef<HTMLDivElement>(null)
  const runCommand = (command: AppCommand): void => {
    if (command === "new-chat") onNewChat?.()
    else {
      requestAnimationFrame(() =>
        root.current?.querySelector<HTMLButtonElement>(COMMAND_BUTTONS[command])?.click(),
      )
    }
  }
  const driver = picker?.selection.providerId
  const menu = useComposerMenu({
    enabled: !hidden && ask === null,
    root,
    draft,
    references,
    client,
    provider: driver === "claude" || driver === "codex" ? driver : undefined,
    instanceId: picker?.selection.instanceId ?? driver,
    hasModel: picker !== undefined,
    onDraft,
    onCommand: runCommand,
  })
  const warnedKey = warning === null ? undefined : findPastedKeys(warning.text)[0]
  const answerWarning = (send: boolean): void => {
    warning?.answer(send)
    setWarning(null)
  }
  const removeKey = (value: string): void => {
    if (warning === null) return
    const text = withoutKey(warning.text, value)
    write(text)
    if (findPastedKeys(text).length > 0) setWarning({ ...warning, text })
    else answerWarning(false)
  }
  const maySend = (text: string): Promise<boolean> =>
    findPastedKeys(text).length === 0
      ? Promise.resolve(true)
      : new Promise((answer) => setWarning({ text, answer }))
  const submit = async (text: string, files: readonly ComposerFile[]): Promise<void> => {
    const withModifier = modifier.current
    modifier.current = false
    if (ask !== null) {
      if (await maySend(ask.text)) ask.onPrimary()
      throw new Error(NOT_SENT)
    }
    if (!guarding && resumable && !canSend(text)) turn?.onResume()
    const sent =
      !guarding &&
      canSend(text) &&
      (await maySend(text)) &&
      (await onSubmit(
        text,
        withDocuments(files, read),
        resolveComposerDispatchMode({ running, supportsSteer, modifier: withModifier }),
      ))
    if (!sent) throw new Error(NOT_SENT)
  }

  return (
    <div
      className="shrink-0 px-6 pb-5 phone:px-3 phone:pb-[calc(var(--safe-bottom)+1rem)]"
      data-slot-name="composer"
      hidden={hidden}
    >
      <AttachedQuestion ask={ask} />
      {dictation.missing && !hidden ? (
        <div className={ATTACHED_CARD}>
          <InstallRequestCard
            part="speech"
            after={DICTATION_GOES_ON}
            busy={false}
            error={null}
            onDismiss={dictation.dismiss}
          />
        </div>
      ) : null}
      <div ref={root} className="relative">
        {menu.view}
        <PromptInput
          multiple
          onSubmit={(message) => submit(message.text, message.files)}
          className="relative z-20 **:data-[slot=input-group]:rounded-2xl **:data-[slot=input-group]:border-line-3 **:data-[slot=input-group]:bg-surface-input dark:**:data-[slot=input-group]:bg-surface-input **:data-[slot=input-group]:shadow-composer"
        >
          {hidden ? null : (
            <>
              <AttachmentsRow client={client} answering={ask !== null} />
              <PhonePhotos onConverting={setConverting} />
              <ChatDocuments
                claude={picker?.selection.providerId === "claude"}
                onReading={setReading}
                onRead={setRead}
              />
              <BrandFiles />
              <PromptInputBody>
                <PromptInputTextarea
                  value={ask === null ? draft : ask.text}
                  disabled={ask?.customAllowed === false}
                  {...menu.input}
                  onChange={(event) => {
                    const { value, selectionStart } = event.currentTarget
                    write(value)
                    menu.onEdit(value, selectionStart)
                  }}
                  onSelect={(event) => {
                    const { selectionStart, selectionEnd } = event.currentTarget
                    menu.onCaret(selectionStart === selectionEnd ? selectionStart : -1)
                  }}
                  onKeyDownCapture={(event) => {
                    if (menu.onKey(event)) {
                      event.preventDefault()
                      event.stopPropagation()
                      return
                    }
                    if (event.key !== "Enter") return
                    modifier.current = hasDispatchModifier(event, platform)
                    if (touch && !modifier.current) event.stopPropagation()
                  }}
                  placeholder={
                    ask === null
                      ? composerPlaceholder(client)
                      : ask.customAllowed
                        ? ASK_OTHER_PLACEHOLDER
                        : waitsForPerson
                          ? ASK_WAIT_PLACEHOLDER
                          : ASK_CLOSED_PLACEHOLDER
                  }
                  className="min-h-15 px-4 pt-4 pb-2 text-sm leading-6"
                />
              </PromptInputBody>
              <PromptInputFooter className="px-2 pt-2 pb-2 pl-3 phone:flex-wrap phone:pl-2">
                <PromptInputTools
                  data-slot-name="composer-tools"
                  className="min-w-0 gap-2 phone:max-w-full"
                >
                  <AttachButton />
                  <DictationButton controls={dictation} disabled={ask?.customAllowed === false} />
                  {client === null ? null : (
                    <ClientPicker
                      side="top"
                      title="Cambiar de cliente"
                      clients={clients}
                      selectedId={client.id}
                      onPick={onPickClient}
                      onCreate={onCreateClient}
                      onPicked={focusComposer}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        title="Cambiar de cliente"
                        className="h-8 max-w-[200px] min-w-24 justify-start gap-2 rounded-[7px] bg-surface-selected px-2 text-sm font-normal text-(--ink-150) hover:bg-surface-card phone:shrink"
                      >
                        <span
                          aria-hidden="true"
                          className="size-2 shrink-0 rounded-full"
                          style={{ background: client.color }}
                        />
                        <span className="min-w-0 flex-1 truncate text-left">{client.name}</span>
                        <ChevronDown
                          strokeWidth={2}
                          aria-hidden="true"
                          className="size-3 shrink-0 text-(--ink-250)"
                        />
                      </Button>
                    </ClientPicker>
                  )}
                  {picker === undefined ||
                  picker.selection.runtimeMode === DEFAULT_RUNTIME_MODE ? null : (
                    <RuntimeModeChip
                      provider={provider}
                      current={picker.selection.runtimeMode}
                      onPick={(runtimeMode) =>
                        picker.onChange({ ...picker.selection, runtimeMode })
                      }
                    />
                  )}
                </PromptInputTools>
                <div
                  data-slot-name="composer-actions"
                  className="flex flex-none items-center gap-2 phone:ml-auto phone:min-w-0 phone:max-w-full phone:flex-initial"
                >
                  {turn?.meter ?? null}
                  {picker === undefined ? (
                    <ModelPickerEmpty loading={blockedReason === ""} />
                  ) : (
                    <ModelPicker
                      providers={picker.providers}
                      selection={picker.selection}
                      lock={picker.lock}
                      onModel={(model) =>
                        picker.onChange(
                          selectModel(
                            picker.selection,
                            picker.providers,
                            model.provider,
                            model.slug,
                            model.instanceId,
                          ),
                        )
                      }
                      onOption={(id, value) =>
                        picker.onChange(setOption(picker.selection, id, value))
                      }
                      onRuntimeMode={(runtimeMode) =>
                        picker.onChange({ ...picker.selection, runtimeMode })
                      }
                    />
                  )}
                  {!running && turn?.backgroundWork === true ? (
                    <StopButton phase={turn.stopPhase} onStop={turn.onStop} background />
                  ) : null}
                  {turn !== undefined && (showStop || (ask !== null && running)) ? (
                    <StopButton phase={turn.stopPhase} onStop={turn.onStop} />
                  ) : null}
                  {ask !== null ? (
                    <PromptInputSubmit
                      size="sm"
                      disabled={!armed}
                      aria-label={primaryLabel(ask.questions, ask.state)}
                      className="h-8 rounded-[9px] px-3 text-sm font-medium disabled:bg-(--ink-500) disabled:text-(--ink-200) disabled:opacity-100"
                    >
                      {primaryLabel(ask.questions, ask.state)}
                    </PromptInputSubmit>
                  ) : showStop && turn !== undefined ? null : (
                    <PromptInputSubmit
                      title={turn === undefined ? "Enviar" : tooltip}
                      aria-label={turn === undefined ? "Enviar" : label}
                      data-guard={guarding || undefined}
                      disabled={!armed}
                      status={sending ? "submitted" : undefined}
                      onClickCapture={(event) => {
                        modifier.current = hasDispatchModifier(event, platform)
                      }}
                      className={cn(
                        "size-8 rounded-[9px] transition-colors disabled:opacity-100",
                        !armed && "bg-(--ink-500) text-(--ink-250)",
                      )}
                    >
                      {sending ? undefined : (
                        <ArrowUp strokeWidth={2.2} aria-hidden="true" className="size-4" />
                      )}
                    </PromptInputSubmit>
                  )}
                </div>
              </PromptInputFooter>
            </>
          )}
        </PromptInput>
      </div>
      {warnedKey === undefined ? null : (
        <PastedKeyDialog
          pastedKey={warnedKey}
          clients={clients}
          onSave={async (command) => {
            const outcome = await changeWindowVault(command)
            return outcome.ok ? undefined : outcome.refusal.message
          }}
          onRemove={() => removeKey(warnedKey.value)}
          onSend={() => answerWarning(true)}
          onCancel={() => answerWarning(false)}
          onClosed={focusComposer}
        />
      )}
      {line === null ? null : (
        <p
          role="status"
          data-slot-name="composer-status"
          className={cn(
            "px-1 pt-2 text-xs",
            line.kind === "refused" ? "text-destructive" : "text-(--ink-250)",
          )}
        >
          {line.text}
        </p>
      )}
      {hidden ? null : (
        <p className="px-1 pt-2 text-xs text-(--ink-250) touch:hidden">
          {ask === null ? COMPOSER_HINT : waitsForPerson ? null : ASK_HINT}
        </p>
      )}
    </div>
  )
}

export function Composer(): JSX.Element {
  const { activeConversationId, setActiveConversationId } = useActiveConversation()
  const { clients, openForm } = useClients()
  const {
    draftOf,
    taskOf,
    referencesOf,
    setDraft: setThreadDraft,
    client,
    pickClient,
    appendLocalMessage,
    markSending,
  } = useNewChat()
  const startChat = useStartChat()
  const [statuses, setStatuses] = useState<Readonly<Record<string, ComposerStatus>>>({})
  const { change: changeTask } = useTasks()
  const { providers, loading, error, refresh } = useProviders()
  const { source: chatSource, provider: liveState, threads, respond } = useLiveChat()
  const thread = threads?.find((candidate) => candidate.id === activeConversationId)
  useSyncExternalStore(
    modelSelectionStore.subscribe,
    modelSelectionStore.getSnapshot,
    modelSelectionStore.getSnapshot,
  )
  const threadKey = activeConversationId ?? NEW_THREAD_KEY
  const draft = draftOf(threadKey)
  const setDraft = (text: string, references?: readonly PromptReference[]): void =>
    setThreadDraft(threadKey, text, undefined, references)
  const setThreadStatus = (thread: string, status: ComposerStatus): void => {
    setStatuses((previous) => ({ ...previous, [thread]: status }))
    markSending(thread, status.kind === "sending")
  }
  const setStatus = (status: ComposerStatus): void => setThreadStatus(threadKey, status)
  const [slots, setSlots] = useState<ComposerSlots>(() => openSlot([], threadKey))
  const opened = openSlot(slots, threadKey)
  if (opened !== slots) setSlots(opened)
  const [waiting, setWaiting] = useState<readonly string[]>([])
  const cameFrom = useRef(activeConversationId)
  useEffect(() => {
    const from = cameFrom.current
    cameFrom.current = activeConversationId
    if (activeConversationId !== null || from === null) return
    const next = waitingChat(waiting, from)
    if (next !== null) setActiveConversationId(next)
  }, [activeConversationId, waiting, setActiveConversationId])
  const latest = useRef({ slots, activeId: activeConversationId })
  latest.current = { slots, activeId: activeConversationId }
  const selection = resolveSelection(
    modelSelectionStore.forThread(threadKey),
    providers,
    activeConversationId !== null && modelSelectionStore.owns(threadKey),
  )
  const bridge = readPromptBridge(typeof window === "undefined" ? undefined : window.aivora)
  const blockedReason =
    bridge !== undefined && selection === null
      ? loading
        ? ""
        : error === undefined
          ? NO_PROVIDER_MESSAGE
          : PROVIDERS_UNREADABLE_MESSAGE
      : undefined

  const selectedStatus =
    providers.find(
      (entry) => entry.instanceId === (selection?.instanceId ?? selection?.providerId),
    ) ?? null
  const source = useTurnSource()
  const providerStatus = selectedStatus ?? source?.snapshot.state.provider ?? null
  const refreshProvider = (providerId: ProviderId): Promise<void> =>
    providerId === "acp" ? refresh() : refresh(selection?.instanceId ?? providerId)
  const running = source?.snapshot.activeRunId != null
  const controls = useTurnControls(source?.control, running, source?.snapshot.backgroundWork)
  const [editing, setEditing] = useState<QueueEdit | null>(null)
  const [saving, setSaving] = useState(false)
  const { ask, lost } = useAgentAsk(
    source === null || editing !== null ? undefined : pendingQuestion(liveState),
    respond,
  )
  const [editingThread, setEditingThread] = useState(threadKey)
  if (editingThread !== threadKey) {
    setEditingThread(threadKey)
    if (editing !== null) {
      setEditing(null)
      setThreadDraft(editingThread, editing.saved, undefined, editing.savedReferences ?? [])
    }
  }

  const submit = async (
    text: string,
    files: readonly ComposerFile[],
    mode: DispatchMode,
  ): Promise<boolean> => {
    if (blockedReason !== undefined) return false
    const references = usedReferences(text, referencesOf(threadKey))
    if (source !== null && editing !== null) {
      if (saving) return false
      if (files.length > 0) {
        setStatus({ kind: "refused", text: EDIT_ATTACHMENTS_MESSAGE })
        return false
      }
      setStatus(IDLE)
      const { saved, savedReferences = [] } = editing
      setSaving(true)
      void source.control
        .edit(editing.run.runId, text, references)
        .then(
          (result) => {
            if (!result.ok && result.message !== undefined) {
              setStatus({ kind: "refused", text: result.message })
            }
          },
          () => undefined,
        )
        .finally(() => {
          setSaving(false)
          setEditing((current) => (current === editing ? null : current))
          setDraft(saved, savedReferences)
        })
      return true
    }
    const threadId = activeConversationId ?? newThreadId()
    const offered =
      conversationClient(thread, clients, client) === null
        ? undefined
        : offerPhotos(
            liveThreadId(threadId),
            files.flatMap((file) => [file, ...picturesOf(file)]),
          )
    if (source !== null && mode !== "send") {
      source.setTurn?.(
        selection === null ? undefined : { ...promptTurn(selection, providers), references },
      )
      setDraft("", [])
      await offered
      const result = await source.control.prompt(text, mode, files)
      if (result.ok) {
        setStatus(IDLE)
        return true
      }
      setDraft(text, references)
      setStatus({ kind: "refused", text: result.message ?? "No se pudo enviar el mensaje." })
      return false
    }
    if (selection !== null) modelSelectionStore.save(threadId, selection)
    const task = taskOf(threadKey)
    const sent = await submitComposer(
      text,
      bridge === undefined
        ? undefined
        : {
            prompt: async (...message) => {
              await offered
              return bridge.prompt(...message)
            },
          },
      {
        ...slotEffects({
          activeId: activeConversationId,
          threadId,
          latest: () => latest.current,
          setSlots,
          setActiveId: (id) => {
            if (id === null) cameFrom.current = null
            setActiveConversationId(id)
          },
          setWaiting,
          setDraft: (thread, value) =>
            value === ""
              ? setThreadDraft(thread, value, null, [])
              : setThreadDraft(thread, value, task, references),
          setStatus: setThreadStatus,
        }),
        appendLocal: (message) => appendLocalMessage(threadId, message),
      },
      files,
      selection === null
        ? undefined
        : {
            ...promptTurn(selection, providers),
            references,
            threadId: liveThreadId(threadId),
            ...(activeConversationId !== null || client === null ? {} : { clientId: client.id }),
          },
    )
    if (sent && bridge !== undefined && task !== undefined) {
      const linked = await changeTask({ kind: "link", taskId: task.id, threadId })
      if (!linked.ok) {
        const text = `El mensaje se envió, pero la tarea no quedó enlazada. ${linked.refusal.message}`
        setThreadStatus(threadId, { kind: "refused", text })
      }
    }
    return sent
  }

  const lock = composerThreadLock({
    state: liveState,
    live: source !== null,
    selection,
    providers,
  })

  const pick = composerPickHandler({ pickClient, setActiveConversationId })
  const view = opened.map((slot) => (
    <ComposerView
      key={slot.id}
      hidden={slot.thread !== threadKey}
      ask={slot.thread === threadKey ? ask : null}
      {...(selection === null
        ? {}
        : {
            picker: {
              providers,
              selection,
              lock,
              onChange: (next: ChatSelection) => modelSelectionStore.save(threadKey, next),
            },
          })}
      {...(blockedReason === undefined ? {} : { blockedReason })}
      draft={draft}
      client={conversationClient(thread, clients, client)}
      clients={clients}
      status={
        lost && slot.thread === threadKey
          ? { kind: "refused", text: ASK_LOST_MESSAGE }
          : (statuses[slot.thread] ?? IDLE)
      }
      references={referencesOf(slot.thread)}
      onDraft={setDraft}
      onSubmit={submit}
      onPickClient={pick}
      onNewChat={startChat}
      onCreateClient={() => {
        focusComposer()
        openForm(undefined, (created) => pick(created.id))
      }}
      platform={currentPlatform()}
      turn={
        source === null
          ? undefined
          : {
              running,
              supportsSteer: source.snapshot.supportsSteer,
              queueHeld: source.snapshot.queueHeld,
              editingQueued: editing !== null,
              saving,
              backgroundWork: source.snapshot.backgroundWork === true,
              stopPhase: controls.stopPhase,
              onStop: () => {
                controls.stop()
              },
              onResume: () => {
                void controls.resume()
              },
              meter: (
                <ContextMeter
                  usage={source.snapshot.state.usage}
                  reportsContextWindow={providerStatus?.reportsContextWindow ?? false}
                  limits={source.snapshot.state.limits}
                />
              ),
            }
      }
    />
  ))
  const lastRunId = source?.snapshot.activeRunId ?? liveState.runOrder.at(-1) ?? null
  const rejected =
    selection !== null && rejectsModel(latestRunError(liveState, lastRunId), selection.model)
  const unavailable =
    selection === null || rejected ? undefined : unavailableModelText(selection, providers)
  const alternative = selection === null ? undefined : alternativeModel(selection, providers)
  const switchModel: BannerAction | undefined =
    selection === null || alternative === undefined
      ? undefined
      : {
          label: `Cambiar a ${alternative.name}`,
          onClick: () => {
            modelSelectionStore.save(
              threadKey,
              selectModel(
                selection,
                providers,
                selection.providerId,
                alternative.slug,
                selection.instanceId ?? selection.providerId,
              ),
            )
            if (rejected && lastRunId !== null && !canSend(draft)) {
              const { text, references = [] } = sentMessage(liveState, lastRunId)
              setDraft(text, references)
            }
          },
        }
  const banner = (
    <>
      <ProviderBanner status={providerStatus} refresh={refreshProvider} />
      {unavailable === undefined ? null : (
        <ErrorBannerView
          text={unavailable}
          {...(switchModel === undefined ? {} : { action: switchModel })}
        />
      )}
    </>
  )
  if (source === null) {
    return (
      <>
        <div data-slot-name="turn-panels" className="shrink-0 px-6 phone:px-3">
          {chatSource.note === null ? null : <ErrorBannerView text={chatSource.note} />}
          {banner}
        </div>
        {view}
      </>
    )
  }
  return (
    <>
      <AttachmentThread value={liveThreadId(activeConversationId)}>
        <TurnPanels
          banner={banner}
          {...(rejected && switchModel !== undefined ? { errorAction: switchModel } : {})}
          source={source}
          controls={controls}
          editingRunId={editing?.run.runId ?? null}
          savingRunId={saving ? (editing?.run.runId ?? null) : null}
          onEdit={(run) => {
            const next = beginQueueEdit(editing, draft, run, referencesOf(threadKey))
            setEditing(next.editing)
            setDraft(next.draft, run.references ?? [])
          }}
          onCancelEdit={() => {
            setDraft(cancelQueueEdit(editing, draft), editing?.savedReferences)
            setEditing(null)
          }}
        />
      </AttachmentThread>
      {view}
    </>
  )
}

interface TurnPanelsProps {
  readonly banner: JSX.Element
  readonly errorAction?: BannerAction
  readonly source: TurnSource
  readonly controls: TurnControls
  readonly editingRunId: string | null
  readonly savingRunId: string | null
  readonly onEdit: (run: QueuedRun) => void
  readonly onCancelEdit: () => void
}

function TurnPanels({
  banner,
  errorAction,
  source,
  controls,
  editingRunId,
  savingRunId,
  onEdit,
  onCancelEdit,
}: TurnPanelsProps): JSX.Element {
  const { snapshot } = source
  const latestRunId = snapshot.activeRunId ?? snapshot.state.runOrder.at(-1) ?? null
  return (
    <div data-slot-name="turn-panels" className="shrink-0 px-6 phone:px-3">
      {banner}
      <ErrorBanner
        state={snapshot.state}
        runId={latestRunId}
        {...(errorAction === undefined ? {} : { action: errorAction })}
      />
      <RunStopNotice
        state={snapshot.state}
        forcing={controls.forcing}
        onForceStop={() => {
          controls.forceStop()
        }}
      />
      <QueueControlView
        queue={snapshot.queue}
        held={snapshot.queueHeld}
        supportsSteer={snapshot.supportsSteer}
        busyRuns={controls.busyRuns}
        editingRunId={editingRunId}
        savingRunId={savingRunId}
        onPromote={(runId) => {
          controls.promote(runId)
        }}
        onEdit={onEdit}
        onCancelEdit={onCancelEdit}
        onRemove={(runId) => {
          controls.cancel(runId)
        }}
      />
    </div>
  )
}
