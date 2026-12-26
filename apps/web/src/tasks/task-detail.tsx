import {
  type Client,
  TASK_STATUSES,
  type Task,
  type TaskEvent,
  type TaskStatus,
  taskStatus,
} from "@aivora/contracts"
import { ChevronRight, MessageSquare, X } from "lucide-react"
import type { JSX } from "react"

import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn } from "@/lib/utils"

import { TaskClient, TaskPriorityMark } from "./task-marks"
import {
  conversationOf,
  dueColor,
  dueLabel,
  eventLabel,
  isFromChat,
  momentLabel,
  STATUS_LOOK,
  type Threads,
} from "./tasks-model"

export type OpenConversation = (threadId: string, runId: string | null) => void

function EventPlace({
  event,
  threads,
  onOpen,
}: {
  readonly event: TaskEvent
  readonly threads: Threads
  readonly onOpen: OpenConversation
}): JSX.Element {
  const conversation = conversationOf(event.threadId, threads)
  if (conversation.kind === "none") return <span>desde Tareas</span>
  if (conversation.kind === "missing") return <span>en una conversación que ya no existe</span>
  return (
    <Button
      type="button"
      variant="link"
      size="xs"
      className="h-auto min-w-0 px-0 text-xs text-brand"
      onClick={() => onOpen(conversation.threadId, event.runId ?? null)}
    >
      <span className="truncate">{`en ${conversation.title}`}</span>
      <span className="sr-only">: ir a ese momento</span>
    </Button>
  )
}

export interface TaskDetailProps {
  readonly task: Task
  readonly client: Client | undefined
  readonly threads: Threads
  readonly today: string
  readonly historyOpen?: boolean
  readonly onMove: (task: Task, status: TaskStatus) => void
  readonly onEdit: (task: Task) => void
  readonly onStart: (task: Task) => void
  readonly onOpen: OpenConversation
  readonly onClose: () => void
}

export function TaskDetail({
  task,
  client,
  threads,
  today,
  historyOpen = false,
  onMove,
  onEdit,
  onStart,
  onOpen,
  onClose,
}: TaskDetailProps): JSX.Element {
  const status = taskStatus(task)
  const done = status === "done"
  const conversation = conversationOf(task.threadId, threads)
  return (
    <aside
      data-slot-name="task-detail"
      aria-label="Detalle de tarea"
      className="flex min-h-0 w-85 flex-none flex-col border-l border-line-1 bg-surface-sidebar"
    >
      <header className="flex h-14 flex-none items-center gap-1 border-b border-(--line-subtle) pr-3 pl-4">
        <span className="flex-1 text-sm font-semibold">Tarea</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Editar ${task.title}`}
          onClick={() => onEdit(task)}
        >
          Editar
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Cerrar detalle"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4">
        <h2
          className={cn(
            "m-0 text-base font-semibold break-words",
            done && "text-(--ink-250) line-through",
          )}
        >
          {task.title}
        </h2>
        <dl className="m-0 grid grid-cols-[84px_minmax(0,1fr)] items-center gap-x-2 gap-y-3 text-sm [&_dd]:m-0 [&_dd]:min-w-0 [&_dt]:text-xs [&_dt]:text-(--ink-250)">
          <dt>Estado</dt>
          <dd>
            <Select value={status} onValueChange={(next) => onMove(task, next as TaskStatus)}>
              <SelectTrigger size="sm" aria-label="Estado" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TASK_STATUSES.map((option) => (
                  <SelectItem key={option} value={option}>
                    {STATUS_LOOK[option].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </dd>
          <dt>Cliente</dt>
          <dd>
            <TaskClient task={task} client={client} />
          </dd>
          <dt>Vence</dt>
          <dd className="text-xs" style={{ color: dueColor(task, today) }}>
            {dueLabel(task, today)}
          </dd>
          <dt>Prioridad</dt>
          <dd>
            <TaskPriorityMark task={task} />
          </dd>
          <dt>Origen</dt>
          <dd className="text-xs text-(--ink-200)">
            {isFromChat(task) ? "Creada desde el chat" : "Creada a mano"}
          </dd>
        </dl>
        <section className="flex flex-col gap-1">
          <h3 className="m-0 text-xs font-normal text-(--ink-250)">Notas</h3>
          <p
            className={cn(
              "m-0 text-sm break-words whitespace-pre-wrap",
              task.notes === "" ? "text-(--ink-250)" : "text-(--ink-150)",
            )}
          >
            {task.notes === "" ? "Sin notas." : task.notes}
          </p>
        </section>
        {conversation.kind === "open" ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            onClick={() => onOpen(conversation.threadId, null)}
          >
            <MessageSquare aria-hidden="true" />
            Ir a la conversación
          </Button>
        ) : done ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            onClick={() => onStart(task)}
          >
            <MessageSquare aria-hidden="true" />
            Empezar conversación
          </Button>
        )}
        <Collapsible defaultOpen={historyOpen}>
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="group/history -ml-2 text-xs">
              <ChevronRight
                aria-hidden="true"
                className="group-data-[state=open]/history:rotate-90"
              />
              Historial
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ol
              aria-label={`Historial de ${task.title}`}
              className="m-0 mt-2 flex list-none flex-col gap-1 border-l border-line-2 pl-3 text-xs text-(--ink-250)"
            >
              {task.history.map((event, index) => (
                <li
                  key={`${String(index)}:${event.at}`}
                  className="flex min-w-0 flex-wrap items-center gap-x-2"
                >
                  <span className="text-(--ink-150)">{eventLabel(event)}</span>
                  <time dateTime={event.at}>{momentLabel(event.at)}</time>
                  <EventPlace event={event} threads={threads} onOpen={onOpen} />
                </li>
              ))}
            </ol>
          </CollapsibleContent>
        </Collapsible>
      </div>
      <footer className="flex-none border-t border-line-1 px-4 py-3">
        <Button
          type="button"
          className="w-full"
          onClick={() => onMove(task, done ? "todo" : "done")}
        >
          {done ? "Reabrir tarea" : "Marcar como hecha"}
        </Button>
      </footer>
    </aside>
  )
}
