import { isTaskDone, type Task, type TaskStatus, taskStatus } from "@aivora/contracts"
import { Plus } from "lucide-react"
import { type JSX, useEffect, useRef, useState } from "react"

import { dateKey, useToday } from "@/calendar/today"
import { useLiveChat } from "@/chat/live-chat"
import { browserStorage } from "@/chat/model-picker"
import { focusComposer, NEW_THREAD_KEY, useNewChat } from "@/chat/new-chat-context"
import { ActiveClientFilter } from "@/clients/active-client-filter"
import { ALL_CLIENTS, passesClientFilter } from "@/clients/client-choice"
import { useClients } from "@/clients/clients-context"
import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useActiveConversation } from "@/layout/conversation-context"
import { useActiveView } from "@/layout/view-context"

import { TaskBoard, taskMoveId } from "./task-board"
import { type OpenConversation, TaskDetail } from "./task-detail"
import { TaskDialog } from "./task-dialog"
import { TaskList } from "./task-list"
import { TaskRequest } from "./task-request"
import { taskCheckboxId } from "./task-row"
import { useTasks } from "./tasks-context"
import {
  readTasksLayout,
  requestDraft,
  STATUS_LOOK,
  saveTasksLayout,
  type TasksLayout,
  taskPrompt,
  tasksSummary,
} from "./tasks-model"

type Notice = { readonly kind: "done" | "failed"; readonly text: string }

export function TasksView({
  initialSelectedId,
}: {
  readonly initialSelectedId?: string | undefined
}): JSX.Element {
  const { status, tasks, error, reload, change } = useTasks()
  const { clients } = useClients()
  const { threads } = useLiveChat()
  const { setView } = useActiveView()
  const { setActiveConversationId, openConversationAt } = useActiveConversation()
  const { filter, pickClient, draftOf, setDraft } = useNewChat()
  const [form, setForm] = useState<{ readonly taskId?: string } | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [layout, setLayout] = useState(() => readTasksLayout(browserStorage()))
  const [selectedId, setSelectedId] = useState(initialSelectedId)
  const today = dateKey(useToday())
  const moving = useRef(false)
  useEffect(() => {
    void reload()
  }, [reload])

  const move = async (task: Task, next: TaskStatus, controlId?: string): Promise<void> => {
    if (moving.current || taskStatus(task) === next) return
    moving.current = true
    const outcome = await change({
      kind: "plan",
      taskId: task.id,
      revision: task.revision,
      status: next,
    })
    moving.current = false
    setNotice(
      outcome.ok
        ? { kind: "done", text: `${STATUS_LOOK[next].label}: ${task.title}` }
        : { kind: "failed", text: outcome.refusal.message },
    )
    if (controlId !== undefined) {
      requestAnimationFrame(() => document.getElementById(controlId)?.focus())
    }
  }

  const start = (task: Task): void => {
    if (task.clientId !== undefined) pickClient(task.clientId)
    setDraft(NEW_THREAD_KEY, taskPrompt(task), task)
    setActiveConversationId(null)
    setView("chat")
  }

  const open: OpenConversation = (threadId, runId) => {
    openConversationAt(threadId, runId)
    setView("chat")
  }

  const shown = tasks.filter(({ clientId }) => passesClientFilter(filter, clientId))
  const selected = shown.find((task) => task.id === selectedId)
  const select = (taskId: string): void =>
    setSelectedId((current) => (current === taskId ? undefined : taskId))
  const views = { tasks: shown, clients, today, selectedId: selected?.id, onSelect: select }

  const ask = (text: string): void => {
    const draft = draftOf(NEW_THREAD_KEY)
    const fresh = draft.trim() === ""
    if (fresh && filter !== ALL_CLIENTS) pickClient(filter)
    setDraft(NEW_THREAD_KEY, requestDraft(draft, text), fresh ? null : undefined)
    setActiveConversationId(null)
    setView("chat")
    requestAnimationFrame(focusComposer)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-slot-name="tasks">
      <header className="flex h-14 flex-none items-center gap-3 border-b border-white/[0.04] pr-4 pl-6">
        <h1 className="m-0 text-lg font-semibold">Tareas</h1>
        <span className="truncate text-xs text-(--ink-200)">
          {status === "ready" ? tasksSummary(shown, today) : null}
        </span>
        <ActiveClientFilter />
        <div className="flex-1" />
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          aria-label="Vista de tareas"
          value={layout}
          onValueChange={(value) => {
            if (value === "") return
            setLayout(value as TasksLayout)
            saveTasksLayout(browserStorage(), value as TasksLayout)
          }}
        >
          <ToggleGroupItem value="board" className="px-3 text-xs">
            Tablero
          </ToggleGroupItem>
          <ToggleGroupItem value="list" className="px-3 text-xs">
            Lista
          </ToggleGroupItem>
        </ToggleGroup>
        <Button type="button" size="sm" onClick={() => setForm({})}>
          <Plus aria-hidden="true" />
          Nueva tarea
        </Button>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <p role="status" className="m-0 px-6 pt-3 text-xs text-(--ink-200) empty:hidden">
            {notice?.kind === "done" ? notice.text : null}
          </p>
          {notice?.kind === "failed" ? (
            <p role="alert" className="m-0 px-6 pt-3 text-sm text-[#FCA5A5]">
              {notice.text}
            </p>
          ) : null}
          {status === "error" ? (
            <div
              role="alert"
              className="flex flex-col items-start gap-2 px-6 pt-3 text-sm text-[#FCA5A5]"
            >
              <span>{`No se pudieron cargar las tareas. ${error ?? ""}`}</span>
              <Button type="button" variant="outline" size="xs" onClick={() => void reload()}>
                Reintentar
              </Button>
            </div>
          ) : null}
          {shown.length === 0 ? (
            <p
              role="status"
              data-slot-name="section-empty-state"
              className="m-0 flex-1 py-10 text-center text-sm text-muted-foreground"
            >
              {status === "error"
                ? null
                : status === "loading"
                  ? "Cargando tareas…"
                  : tasks.length === 0
                    ? "Sin tareas todavía."
                    : "Este cliente no tiene tareas."}
            </p>
          ) : layout === "board" ? (
            <TaskBoard
              {...views}
              onMove={(task, next) => void move(task, next, taskMoveId(task.id))}
            />
          ) : (
            <TaskList
              {...views}
              onToggle={(task) =>
                void move(task, isTaskDone(task) ? "todo" : "done", taskCheckboxId(task.id))
              }
            />
          )}
          <TaskRequest onRequest={ask} />
        </div>
        {selected === undefined ? null : (
          <TaskDetail
            key={selected.id}
            task={selected}
            client={clients.find((client) => client.id === selected.clientId)}
            threads={threads}
            today={today}
            onMove={(task, next) => void move(task, next)}
            onEdit={(task) => setForm({ taskId: task.id })}
            onStart={start}
            onOpen={open}
            onClose={() => setSelectedId(undefined)}
          />
        )}
      </div>
      <TaskDialog
        open={form !== null}
        task={tasks.find((task) => task.id === form?.taskId)}
        clients={clients}
        today={today}
        change={change}
        onSaved={() => {
          setForm(null)
          setNotice({ kind: "done", text: "Tarea guardada." })
        }}
        onClose={() => setForm(null)}
      />
    </div>
  )
}
