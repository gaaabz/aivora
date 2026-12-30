import type { Client, Piece, PieceStatus } from "@aivora/contracts"
import {
  Clock,
  FolderOpen,
  FolderPlus,
  GraduationCap,
  Palette,
  SquareCheck,
  TriangleAlert,
} from "lucide-react"
import {
  type ComponentProps,
  type JSX,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

import { STATUS } from "@/calendar/calendar-model"
import { STATUS_ICONS } from "@/calendar/status-icons"
import { dateKey, useToday } from "@/calendar/today"
import { ClientAvatar } from "@/clients/client-avatar"
import { useClientFolder } from "@/clients/client-folder"
import { useActiveConversation } from "@/layout/conversation-context"
import { cn } from "@/lib/utils"
import { useLotes } from "@/lotes/lotes-context"
import { SettingsTrigger, useOpenClientSettings } from "@/settings/settings-dialog"
import type { ClientSectionId } from "@/settings/settings-nav"
import { useTasks } from "@/tasks/tasks-context"
import { dueColor, dueLabel } from "@/tasks/tasks-model"

import { useLiveChat } from "../live-chat"
import { lotesChangeKey } from "../live-lote-model"
import { liveThreadId } from "../live-session"
import { NETWORK_NAMES, NetworkTile } from "../network-tile"
import {
  CLIENT_CARD_GAP,
  CLIENT_CARD_WIDTH,
  type ClientCardDensity,
  type ContentHeights,
  clientCardDensity,
} from "./client-card-layout"
import {
  type ClientCardData,
  type ClientCardFolder,
  type ClientPieces,
  clientCardData,
  countLabel,
  whenLabel,
} from "./client-card-model"
import { useClientExtras } from "./use-client-extras"

const ROW_CLASS =
  "flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] font-medium text-foreground/80 outline-none hover:bg-white/[0.08] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset touch:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0"

const ROWS: Readonly<Record<ClientCardDensity, number>> = { full: 3, compact: 1, essential: 0 }

const NO_HEIGHTS: ContentHeights = { full: 0, compact: 0 }

function Row({
  icon,
  meta,
  children,
  className,
  ...props
}: ComponentProps<"button"> & {
  readonly icon: ReactNode
  readonly meta?: ReactNode
}): JSX.Element {
  return (
    <button type="button" className={cn(ROW_CLASS, className)} {...props}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {meta === undefined ? null : (
        <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
          {meta}
        </span>
      )}
    </button>
  )
}

function Section({
  title,
  showHeading,
  children,
}: {
  readonly title: string
  readonly showHeading: boolean
  readonly children: ReactNode
}): JSX.Element {
  const id = useId()
  return (
    <section
      aria-labelledby={showHeading ? id : undefined}
      aria-label={showHeading ? undefined : title}
      className="border-line-1 px-2 pt-2 pb-2.5 not-first:border-t"
    >
      {showHeading ? (
        <div className="mb-1 flex min-h-8 min-w-0 items-center px-2.5">
          <h3
            id={id}
            className="m-0 min-w-0 truncate text-[11px] leading-4 font-medium text-muted-foreground select-none"
          >
            {title}
          </h3>
        </div>
      ) : null}
      {children}
    </section>
  )
}

function StatusIcon({ status }: { readonly status: PieceStatus }): JSX.Element {
  const Icon = STATUS_ICONS[status]
  return <Icon aria-hidden="true" style={{ color: STATUS[status].color }} />
}

function ClientRow({
  client,
  onOpen,
}: {
  readonly client: Client
  readonly onOpen: () => void
}): JSX.Element {
  const accounts = [
    { network: "instagram", account: client.instagramAccount },
    { network: "facebook", account: client.metaPageName ?? client.facebookAccount },
  ] as const
  return (
    <button type="button" className={cn(ROW_CLASS, "py-1.5")} onClick={onOpen}>
      <ClientAvatar client={client} className="size-8 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-foreground">{client.name}</span>
        {accounts.map(({ network, account }) =>
          account === undefined || account === "" ? null : (
            <span
              key={network}
              className="flex min-w-0 items-center gap-1.5 text-xs font-normal text-muted-foreground"
            >
              <NetworkTile
                network={network}
                size={14}
                glyph={9}
                radius={4}
                label={NETWORK_NAMES[network]}
              />
              <span className="truncate">{account}</span>
            </span>
          ),
        )}
      </span>
    </button>
  )
}

function PieceRows({
  pieces: { review, undated, next, failed },
  rows,
  today,
  onOpen,
}: {
  readonly pieces: ClientPieces
  readonly rows: number
  readonly today: string
  readonly onOpen: (id: string) => void
}): JSX.Element {
  const count = (status: PieceStatus, [first]: readonly Piece[], label: string) =>
    first === undefined ? null : (
      <Row icon={<StatusIcon status={status} />} onClick={() => onOpen(first.id)}>
        {label}
      </Row>
    )
  return (
    <>
      {count("draft", review, `${review.length} por revisar`)}
      {count(
        "approved",
        undated,
        countLabel(undated.length, "aprobada sin fecha", "aprobadas sin fecha"),
      )}
      {next.slice(0, rows).map(({ id, network, schedule }) => (
        <Row
          key={id}
          icon={<NetworkTile network={network} size={16} glyph={10} radius={4} />}
          meta={schedule === undefined ? undefined : whenLabel(schedule.date, schedule.time, today)}
          onClick={() => onOpen(id)}
        >
          {NETWORK_NAMES[network]}
        </Row>
      ))}
      {failed.map(({ id, network, status }) => (
        <Row
          key={id}
          icon={<StatusIcon status={status} />}
          meta={STATUS[status].label}
          onClick={() => onOpen(id)}
        >
          {NETWORK_NAMES[network]}
        </Row>
      ))}
    </>
  )
}

function FolderRows({
  folder: { canOpen, offered, notice },
  onOpenFolder,
  onSettings,
}: {
  readonly folder: ClientCardFolder
  readonly onOpenFolder: () => void
  readonly onSettings: () => void
}): JSX.Element {
  return (
    <>
      {canOpen ? (
        <Row
          icon={<FolderOpen aria-hidden="true" className="text-muted-foreground" />}
          onClick={onOpenFolder}
        >
          Abrir carpeta
        </Row>
      ) : null}
      {offered ? (
        <Row
          icon={<FolderPlus aria-hidden="true" className="text-muted-foreground" />}
          onClick={onSettings}
        >
          Llenar su carpeta
        </Row>
      ) : null}
      {notice === undefined ? null : (
        <button
          type="button"
          className={cn(ROW_CLASS, "items-start py-1.5 text-danger")}
          onClick={onSettings}
        >
          <TriangleAlert aria-hidden="true" />
          <span role="status" className="min-w-0 flex-1 text-xs font-normal wrap-anywhere">
            {notice}
          </span>
        </button>
      )}
    </>
  )
}

export interface ClientCardLinks {
  readonly onOpenClient: (section: ClientSectionId) => void
  readonly onOpenPiece: (id: string) => void
  readonly onOpenTask: (id?: string) => void
  readonly onOpenFolder?: () => void
}

export function ClientCardContent({
  data: { client, pieces, tasks, routine, notes, proposals, lessons, folder },
  density,
  today,
  onOpenClient,
  onOpenPiece,
  onOpenTask,
  onOpenFolder = () => undefined,
}: ClientCardLinks & {
  readonly data: ClientCardData
  readonly density: ClientCardDensity
  readonly today: string
}): JSX.Element {
  const showHeading = density === "full"
  const rows = ROWS[density]
  const more = tasks.length - Math.min(tasks.length, rows)
  return (
    <>
      <Section title="Cliente" showHeading={false}>
        <ClientRow client={client} onOpen={() => onOpenClient("general")} />
        {folder === undefined ? null : (
          <FolderRows
            folder={folder}
            onOpenFolder={onOpenFolder}
            onSettings={() => onOpenClient("general")}
          />
        )}
      </Section>
      {Object.values(pieces).every((group) => group.length === 0) ? null : (
        <Section title="Publicaciones" showHeading={showHeading}>
          <PieceRows pieces={pieces} rows={rows} today={today} onOpen={onOpenPiece} />
        </Section>
      )}
      {tasks.length === 0 ? null : (
        <Section title="Tareas" showHeading={showHeading}>
          {tasks.slice(0, rows).map((task) => (
            <Row
              key={task.id}
              icon={<SquareCheck aria-hidden="true" className="text-muted-foreground" />}
              meta={
                task.dueDate === undefined ? undefined : (
                  <span style={{ color: dueColor(task, today) }}>{dueLabel(task, today)}</span>
                )
              }
              onClick={() => onOpenTask(task.id)}
            >
              {task.title}
            </Row>
          ))}
          {more === 0 ? null : (
            <Row
              icon={<span aria-hidden="true" className="w-4" />}
              className="text-muted-foreground"
              onClick={() => onOpenTask()}
            >
              {rows === 0
                ? countLabel(more, "tarea abierta", "tareas abiertas")
                : countLabel(more, "tarea más", "tareas más")}
            </Row>
          )}
        </Section>
      )}
      {routine === undefined ? null : (
        <Section title="Rutinas" showHeading={showHeading}>
          <SettingsTrigger asChild>
            <Row
              icon={<Clock aria-hidden="true" className="text-muted-foreground" />}
              meta={whenLabel(dateKey(new Date(routine.at)), routine.time, today)}
            >
              {routine.prompt}
            </Row>
          </SettingsTrigger>
        </Section>
      )}
      {notes === "" && proposals === 0 && lessons === 0 ? null : (
        <Section title="Marca" showHeading={showHeading}>
          {notes === "" ? null : (
            <button
              type="button"
              className={cn(ROW_CLASS, "py-1.5")}
              onClick={() => onOpenClient("brand")}
            >
              <span
                className={cn(
                  "text-xs font-normal text-muted-foreground wrap-anywhere",
                  density === "full" ? "line-clamp-2" : "line-clamp-1",
                )}
              >
                {notes}
              </span>
            </button>
          )}
          {proposals === 0 ? null : (
            <Row
              icon={<Palette aria-hidden="true" className="text-muted-foreground" />}
              onClick={() => onOpenClient("brand")}
            >
              {countLabel(proposals, "propuesta por aprobar", "propuestas por aprobar")}
            </Row>
          )}
          {lessons === 0 ? null : (
            <Row
              icon={<GraduationCap aria-hidden="true" className="text-muted-foreground" />}
              onClick={() => onOpenClient("memory")}
            >
              {countLabel(lessons, "lección por aprobar", "lecciones por aprobar")}
            </Row>
          )}
        </Section>
      )}
    </>
  )
}

export interface ClientCardProps {
  readonly client: Client
  readonly height: number
  readonly onOpenPiece: (id: string) => void
  readonly onOpenTask: (id?: string) => void
}

export function ClientCard({
  client,
  height,
  onOpenPiece,
  onOpenTask,
}: ClientCardProps): JSX.Element {
  const { activeConversationId } = useActiveConversation()
  const { provider, threads } = useLiveChat()
  const { pieces } = useLotes()
  const { tasks } = useTasks()
  const openClient = useOpenClientSettings()
  const today = dateKey(useToday())
  const extras = useClientExtras(
    client.id,
    lotesChangeKey(liveThreadId(activeConversationId), provider, threads),
  )
  const { status, notice, open } = useClientFolder(client)
  const folder =
    status === undefined
      ? undefined
      : { canOpen: status.folder !== undefined, offered: status.state === "offer", notice }
  const data = clientCardData({ client, pieces, tasks, ...extras, folder, now: Date.now() })
  const contentKey = JSON.stringify(data)
  const contentRef = useRef<HTMLDivElement>(null)
  const [measured, setMeasured] = useState({ key: contentKey, heights: NO_HEIGHTS })
  const density = clientCardDensity(
    height,
    measured.key === contentKey ? measured.heights : NO_HEIGHTS,
  )
  useLayoutEffect(() => {
    const element = contentRef.current
    if (element === null || density === "essential") return
    const frame = element.closest<HTMLElement>("[data-slot-name=client-card]")
    const border = frame === null ? 0 : frame.offsetHeight - frame.clientHeight
    const next = element.offsetHeight + border
    setMeasured((current) => {
      const heights = current.key === contentKey ? current.heights : NO_HEIGHTS
      return current.key === contentKey && heights[density] === next
        ? current
        : { key: contentKey, heights: { ...heights, [density]: next } }
    })
  }, [contentKey, density])
  return (
    <aside
      aria-label="Datos del cliente"
      data-slot-name="client-card"
      data-density={density}
      className="absolute z-20 isolate grid grid-rows-[minmax(0,1fr)] overflow-hidden rounded-2xl border border-line-3 bg-popover/80 backdrop-blur-[16px] contain-paint"
      style={{
        top: CLIENT_CARD_GAP,
        right: CLIENT_CARD_GAP,
        width: CLIENT_CARD_WIDTH,
        maxHeight: height,
      }}
    >
      <div className="min-h-0 overflow-x-hidden overflow-y-auto">
        <div ref={contentRef}>
          <ClientCardContent
            data={data}
            density={density}
            today={today}
            onOpenClient={(section) => openClient({ clientId: client.id, section })}
            onOpenPiece={onOpenPiece}
            onOpenTask={onOpenTask}
            onOpenFolder={() => void open()}
          />
        </div>
      </div>
    </aside>
  )
}
