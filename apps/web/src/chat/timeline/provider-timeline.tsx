import { type PromptReference, splitReferences, type UserInputRequestItem } from "@aivora/contracts"
import {
  BrainIcon,
  ChevronRightIcon,
  FileDiffIcon,
  ImageIcon,
  InfoIcon,
  LoaderCircleIcon,
  SearchIcon,
  TerminalIcon,
  TriangleAlertIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react"
import { Fragment, type JSX, type ReactNode, useState } from "react"

import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"
import { VideoProgress } from "@/media/video-progress"
import { ApprovalCard } from "../approval-card"
import { SentAttachments } from "../attachment-tile"
import { HandoffRow } from "../handoff-row"
import { LiveBrandCard } from "../live-brand"
import { LiveLoteCard } from "../live-lote"
import { LiveRecreationCard } from "../live-recreation"
import { LiveVideoCard } from "../live-video"
import { MessageTime } from "../message-time"
import { USER_BUBBLE } from "../messages-model"
import type {
  ProviderRow,
  ProviderRowStatus,
  ProviderThinkingRow,
  ProviderWorkEntry,
  ProviderWorkGroupRow,
} from "../model/rows"
import { PlanCard, TodoListCard } from "../plan-card"
import { QuestionSummary } from "../question-summary"
import type { RespondToRequest } from "../use-request-responder"
import { ActivityLabel, ThinkingLine, TurnHeader } from "../working-row"

function toneClass(status: ProviderRowStatus): string {
  switch (status) {
    case "failed":
      return "text-danger"
    default:
      return "text-(--ink-250)"
  }
}

function isActive(status: ProviderRowStatus): boolean {
  return status === "idle" || status === "pending" || status === "running" || status === "waiting"
}

function Activity({ active }: { readonly active: boolean }): JSX.Element | null {
  if (!active) return null
  return (
    <LoaderCircleIcon
      data-slot-name="activity"
      aria-label="En curso"
      strokeWidth={1.7}
      className="size-3 animate-spin"
    />
  )
}

const lineClass =
  "group -mx-1 flex min-h-8 w-[calc(100%+0.5rem)] items-center gap-3 rounded-md px-1 text-left text-sm cursor-pointer hover:bg-white/[0.03]"

function Chevron(): JSX.Element {
  return (
    <ChevronRightIcon
      aria-hidden="true"
      strokeWidth={1.7}
      className="size-4 flex-none text-(--ink-250) transition-transform group-data-[state=open]:rotate-90"
    />
  )
}

type Thought = Pick<ProviderThinkingRow, "active" | "text" | "preview">

function ThoughtContent({ thought }: { readonly thought: Thought }): JSX.Element {
  return (
    <CollapsibleContent className="whitespace-pre-wrap pl-7 text-sm text-(--ink-250)">
      {thought.active ? <span className="line-clamp-1">{thought.preview}</span> : thought.text}
    </CollapsibleContent>
  )
}

function ThinkingRowView({
  row,
}: {
  readonly row: Thought & Pick<ProviderThinkingRow, "label" | "status">
}): JSX.Element {
  return (
    <Collapsible data-slot-name="thinking" data-active={row.active}>
      <CollapsibleTrigger className={cn(lineClass, toneClass(row.status))}>
        <BrainIcon aria-hidden="true" strokeWidth={1.7} className="size-4 flex-none" />
        <span>{row.label}</span>
        <Activity active={row.active} />
        <Chevron />
      </CollapsibleTrigger>
      <ThoughtContent thought={row} />
    </Collapsible>
  )
}

function OutputBlock({
  output,
  exitCode,
}: {
  readonly output: string | null
  readonly exitCode: number | null
}): JSX.Element | null {
  if (output === null && exitCode === null) return null
  return (
    <div className="ml-6 rounded-md border border-white/[0.06] bg-black/20 p-2 font-mono text-xs">
      {output === null ? null : (
        <pre data-slot-name="command-output" className="max-h-64 overflow-auto whitespace-pre-wrap">
          {output}
        </pre>
      )}
      {exitCode === null ? null : (
        <div data-slot-name="exit-code" className="text-(--ink-250)">
          exit {exitCode}
        </div>
      )}
    </div>
  )
}

function EntryLine({
  icon: Icon,
  label,
  detail,
  status,
}: {
  readonly icon: typeof TerminalIcon
  readonly label: string
  readonly detail: string
  readonly status: ProviderRowStatus
}): JSX.Element {
  return (
    <>
      <Icon aria-hidden="true" strokeWidth={1.7} className="size-4 flex-none" />
      <span className="flex-none">{label}</span>
      <span className="truncate font-mono text-xs text-(--ink-250)">{detail}</span>
      <Activity active={isActive(status)} />
    </>
  )
}

function WorkEntryView({ entry }: { readonly entry: ProviderWorkEntry }): JSX.Element {
  switch (entry.kind) {
    case "thinking":
      return <ThinkingRowView row={entry} />
    case "command":
      return (
        <Collapsible data-slot-name="command" data-status={entry.status}>
          <CollapsibleTrigger className={cn(lineClass, toneClass(entry.status))}>
            <EntryLine
              icon={TerminalIcon}
              label={entry.label}
              detail={entry.command}
              status={entry.status}
            />
            <Chevron />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <OutputBlock output={entry.output} exitCode={entry.exitCode} />
          </CollapsibleContent>
        </Collapsible>
      )
    case "file-change":
      return (
        <Collapsible data-slot-name="file-change" data-status={entry.status}>
          <CollapsibleTrigger className={cn(lineClass, toneClass(entry.status))}>
            <FileDiffIcon aria-hidden="true" strokeWidth={1.7} className="size-4 flex-none" />
            <span className="truncate font-mono text-xs">{entry.path}</span>
            <span className="text-success">+{entry.additions}</span>
            <span className="text-danger">-{entry.deletions}</span>
            <Activity active={isActive(entry.status)} />
            <Chevron />
          </CollapsibleTrigger>
          <CollapsibleContent>
            {entry.diff === null ? null : (
              <pre className="ml-6 overflow-auto rounded-md bg-black/20 p-2 font-mono text-xs">
                {entry.diff}
              </pre>
            )}
          </CollapsibleContent>
        </Collapsible>
      )
    case "file-search":
      return (
        <div data-slot-name="file-search" className={cn(lineClass, toneClass(entry.status))}>
          <EntryLine
            icon={SearchIcon}
            label="Buscó archivos"
            detail={entry.pattern}
            status={entry.status}
          />
        </div>
      )
    case "web-search":
      return (
        <div data-slot-name="web-search" className={cn(lineClass, toneClass(entry.status))}>
          <EntryLine
            icon={SearchIcon}
            label="Buscó en la web"
            detail={entry.patterns.join(", ")}
            status={entry.status}
          />
        </div>
      )
    case "tool":
      return (
        <div data-slot-name="tool" className={cn(lineClass, toneClass(entry.status))}>
          <EntryLine
            icon={entry.detail === undefined ? WrenchIcon : ImageIcon}
            label={entry.name}
            detail=""
            status={entry.status}
          />
          {entry.detail === undefined || entry.detail === "" ? null : (
            <span className="min-w-0 text-sm text-(--ink-250)">{entry.detail}</span>
          )}
          {entry.videoTarget === undefined ? null : <VideoProgress target={entry.videoTarget} />}
        </div>
      )
  }
}

const STEP_ICONS: Readonly<Record<ProviderWorkEntry["kind"], typeof TerminalIcon>> = {
  thinking: BrainIcon,
  command: TerminalIcon,
  "file-change": FileDiffIcon,
  "file-search": SearchIcon,
  "web-search": SearchIcon,
  tool: WrenchIcon,
}

interface Disclosure {
  readonly open?: boolean | undefined
  readonly onToggle?: (() => void) | undefined
}

function WorkRowView({
  row,
  open,
  onToggle,
}: Disclosure & { readonly row: ProviderWorkGroupRow | ProviderThinkingRow }): JSX.Element {
  const thought = row.kind === "provider-thinking" ? row : null
  const group = row.kind === "provider-work-group" ? row : null
  const step = group === null ? "thinking" : group.step
  const Icon = step === null ? null : STEP_ICONS[step]
  const failures = group?.failures ?? 0
  const shownInside = open === true && group?.entries.some(({ status }) => isActive(status))
  return (
    <Collapsible
      data-slot-name={group === null ? "thinking" : "work-group"}
      data-active={row.active}
      open={open}
      onOpenChange={onToggle}
    >
      <CollapsibleTrigger
        className={cn(
          lineClass,
          "border-b border-transparent",
          thought === null ? "text-(--ink-250) hover:text-(--ink-150)" : toneClass(thought.status),
          step === null && "rounded-none border-line-1 hover:bg-transparent",
        )}
      >
        {Icon === null ? null : (
          <Icon aria-hidden="true" strokeWidth={1.7} className="size-4 flex-none" />
        )}
        <ActivityLabel active={row.active && shownInside !== true}>
          {row.kind === "provider-thinking" ? row.label : row.summary}
        </ActivityLabel>
        {failures === 0 ? null : (
          <span
            data-slot-name="failures"
            className="flex flex-none items-center gap-1 text-xs text-danger"
          >
            <XIcon aria-hidden="true" className="size-3" />
            {failures === 1 ? "1 fallo" : `${failures} fallos`}
          </span>
        )}
        <Chevron />
      </CollapsibleTrigger>
      {thought === null ? null : <ThoughtContent thought={thought} />}
      {group === null ? null : (
        <CollapsibleContent className="flex flex-col pt-2">
          {group.entries.map((entry) => (
            <WorkEntryView key={entry.id} entry={entry} />
          ))}
        </CollapsibleContent>
      )}
    </Collapsible>
  )
}

export const QUESTION_CLOSED_MESSAGE =
  "Esta pregunta se cerró sin respuesta. Escribe un mensaje para seguir."

const responderUnavailable: RespondToRequest = async () => ({
  ok: false,
  error: "request_not_live",
})

function QuestionRow({ item }: { readonly item: UserInputRequestItem }): JSX.Element | null {
  if (item.answers !== undefined) {
    return <QuestionSummary questions={item.questions} answers={item.answers} />
  }
  const { browser, install } = item.questions[0] ?? {}
  if (item.status === "waiting" || browser !== undefined || install !== undefined) return null
  return (
    <div data-slot-name="question-closed" className="flex flex-col gap-1 text-sm text-(--ink-250)">
      {item.questions.map(({ id, question }) => (
        <span key={id} className="wrap-anywhere">
          {question}
        </span>
      ))}
      <span className="text-(--ink-200)">{QUESTION_CLOSED_MESSAGE}</span>
    </div>
  )
}

function SentText({
  text,
  references,
}: {
  readonly text: string
  readonly references: readonly PromptReference[]
}): JSX.Element {
  let at = 0
  return (
    <>
      {splitReferences(text, references).map((part) => {
        const key = at
        at += typeof part === "string" ? part.length : part.label.length
        return typeof part === "string" ? (
          part
        ) : (
          <span
            key={key}
            data-slot-name="reference"
            className="rounded-sm bg-surface-selected px-1 font-medium wrap-anywhere"
          >
            {part.label}
          </span>
        )
      })}
    </>
  )
}

export function ProviderRowView({
  row,
  respond = responderUnavailable,
  open,
  onToggle,
}: Disclosure & {
  readonly row: ProviderRow
  readonly respond?: RespondToRequest
}): JSX.Element | null {
  switch (row.kind) {
    case "provider-user":
      return (
        <div data-slot-name="user-message" className="flex flex-col gap-2">
          {row.attachments === undefined ? null : <SentAttachments attachments={row.attachments} />}
          <Message from="user" className="max-w-[78%]">
            <MessageContent className={USER_BUBBLE}>
              {row.steered ? (
                <span data-slot-name="steered" className="text-xs text-(--ink-200)">
                  Mensaje dirigido
                </span>
              ) : null}
              <p className="whitespace-pre-wrap">
                <SentText text={row.text} references={row.references ?? []} />
              </p>
            </MessageContent>
          </Message>
          <MessageTime at={row.at} className="-mt-1 self-end pr-1" />
        </div>
      )
    case "provider-assistant":
      return (
        <Message from="assistant" data-slot-name="assistant-message" className="max-w-full">
          <MessageContent
            className={cn(
              "w-full text-sm leading-relaxed text-pretty",
              row.status === "completed" || isActive(row.status)
                ? "text-(--ink-150)"
                : toneClass(row.status),
            )}
          >
            <MessageResponse className="space-y-3">{row.text}</MessageResponse>
            {row.streaming ? (
              <span
                data-slot-name="cursor"
                aria-hidden="true"
                className="inline-block h-4 w-1 animate-pulse bg-(--ink-150)"
              />
            ) : null}
          </MessageContent>
          <MessageTime at={row.at} className="-mt-0.5" />
        </Message>
      )
    case "provider-thinking":
    case "provider-work-group":
      return <WorkRowView row={row} open={open} onToggle={onToggle} />
    case "provider-activity":
      return <ThinkingLine />
    case "provider-todo":
      return <TodoListCard steps={row.steps} />
    case "provider-plan":
      return <PlanCard markdown={row.markdown} streaming={row.streaming} />
    case "provider-notice":
      return (
        <div
          data-slot-name="notice"
          data-level={row.level}
          className={cn(
            "flex items-center gap-2 text-sm",
            row.level === "error"
              ? "text-danger"
              : row.level === "warning"
                ? "text-warning"
                : "text-(--ink-250)",
          )}
        >
          <InfoIcon aria-hidden="true" strokeWidth={1.7} className="size-4 flex-none" />
          {row.message}
        </div>
      )
    case "provider-error":
      return (
        <div data-slot-name="error" className="flex items-center gap-2 text-sm text-danger">
          <TriangleAlertIcon aria-hidden="true" strokeWidth={1.7} className="size-4 flex-none" />
          <span>{row.message}</span>
          {row.retryLabel === null ? null : (
            <span className="flex-none text-(--ink-250)">{row.retryLabel}</span>
          )}
        </div>
      )
    case "provider-compaction":
      return (
        <div data-slot-name="compaction" className="text-xs text-(--ink-250)">
          {row.summary}
        </div>
      )
    case "provider-interruption":
      return (
        <div data-slot-name="interruption" className="text-xs text-(--ink-250)">
          {row.message}
        </div>
      )
    case "provider-request":
      return row.request === "approval" ? (
        <ApprovalCard item={row.item} respond={respond} />
      ) : (
        <QuestionRow item={row.item} />
      )
    case "provider-turn-header":
      return (
        <TurnHeader
          label={row.label}
          since={row.since}
          open={open}
          onToggle={row.folds.length === 0 ? undefined : onToggle}
        />
      )
    case "provider-handoff":
      return (
        <HandoffRow label="Traspaso de contexto" from={row.from} to={row.to} failed={row.failed} />
      )
    case "provider-lote":
      return <LiveLoteCard lote={row.lote} />
    case "provider-brand":
      return <LiveBrandCard row={row} />
    case "provider-recreation":
      return <LiveRecreationCard row={row} />
    case "provider-video":
      return <LiveVideoCard row={row} />
    default:
      return null
  }
}

export function ProviderTimeline({
  rows,
  respond,
  markedRowId,
  marker,
  onFold,
  readsTurn,
}: {
  readonly rows: readonly ProviderRow[]
  readonly respond?: RespondToRequest
  readonly markedRowId?: string | undefined
  readonly marker?: ReactNode
  readonly onFold?: () => void
  readonly readsTurn?: () => boolean
}): JSX.Element {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [seen, setSeen] = useState<{ readonly marked?: string; readonly live?: string }>({})
  const headers = rows.filter((row) => row.kind === "provider-turn-header")
  const live = headers.find(({ since }) => since !== undefined)?.id
  if (seen.marked !== markedRowId || seen.live !== live) {
    setSeen({ marked: markedRowId, live })
    const marked =
      markedRowId === undefined || markedRowId === seen.marked
        ? undefined
        : headers.find(({ folds }) => folds.includes(markedRowId))?.id
    const ended = seen.live !== live && readsTurn?.() === true ? seen.live : undefined
    const kept = [marked, ended].filter((id) => id !== undefined)
    if (kept.length > 0) setOpened(new Set([...opened, ...kept]))
  }
  const hidden = new Set(headers.flatMap(({ id, folds }) => (opened.has(id) ? [] : folds)))
  const toggle = (row: ProviderRow): void => {
    if (row.kind === "provider-turn-header") onFold?.()
    setOpened((previous) => {
      const next = new Set(previous)
      if (!next.delete(row.id)) next.add(row.id)
      return next
    })
  }
  return (
    <div data-slot-name="provider-timeline" className="flex flex-col gap-3">
      {rows.map((row) =>
        hidden.has(row.id) ? null : (
          <Fragment key={row.id}>
            {row.id === markedRowId ? marker : null}
            <ProviderRowView
              row={row}
              respond={respond}
              open={opened.has(row.id)}
              onToggle={() => toggle(row)}
            />
          </Fragment>
        ),
      )}
    </div>
  )
}
