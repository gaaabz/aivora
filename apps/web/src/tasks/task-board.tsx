import {
  type Client,
  TASK_STATUSES,
  type Task,
  type TaskStatus,
  taskStatus,
} from "@aivora/contracts"
import { ArrowRight } from "lucide-react"
import { type JSX, useState } from "react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import { Dot, FromChat, TaskClient, TaskPriorityMark } from "./task-marks"
import { byDueDate, dueColor, dueLabel, isFromChat, STATUS_LOOK } from "./tasks-model"

const DRAG_TYPE = "application/x-aivora-task"

export function taskMoveId(taskId: string): string {
  return `task-move-${taskId}`
}

export interface TaskBoardProps {
  readonly tasks: readonly Task[]
  readonly clients: readonly Client[]
  readonly today: string
  readonly selectedId: string | undefined
  readonly onSelect: (taskId: string) => void
  readonly onMove: (task: Task, status: TaskStatus) => void
}

function TaskCard({
  task,
  client,
  today,
  selected,
  onSelect,
  onMove,
}: Omit<TaskBoardProps, "tasks" | "clients" | "selectedId"> & {
  readonly task: Task
  readonly client: Client | undefined
  readonly selected: boolean
}): JSX.Element {
  const status = taskStatus(task)
  const { next } = STATUS_LOOK[status]
  const move = `Pasar a ${STATUS_LOOK[next].label}`
  return (
    <li
      data-slot-name="task-card"
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(DRAG_TYPE, task.id)
        event.dataTransfer.effectAllowed = "move"
      }}
      className={cn(
        "relative flex cursor-grab flex-col gap-2 rounded-lg border border-line-1 bg-surface-card p-3 hover:bg-surface-selected",
        selected && "border-(--line-strong) bg-surface-selected",
      )}
    >
      <button
        type="button"
        aria-pressed={selected}
        onClick={() => onSelect(task.id)}
        className={cn(
          "cursor-[inherit] text-left text-sm break-words outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring",
          status === "done" && "text-(--ink-250) line-through",
        )}
      >
        {task.title}
      </button>
      <div className="flex min-w-0 items-center gap-2">
        <div className="min-w-0 flex-1">
          <TaskClient task={task} client={client} />
        </div>
        {isFromChat(task) ? <FromChat /> : null}
      </div>
      <div className="flex items-center gap-3">
        <TaskPriorityMark task={task} />
        <span className="flex-1 text-xs" style={{ color: dueColor(task, today) }}>
          {dueLabel(task, today)}
        </span>
        <Button
          id={taskMoveId(task.id)}
          type="button"
          variant="ghost"
          size="icon-xs"
          title={move}
          aria-label={`${move}: ${task.title}`}
          onClick={() => onMove(task, next)}
          className="relative z-10"
        >
          <ArrowRight aria-hidden="true" />
        </Button>
      </div>
    </li>
  )
}

export function TaskBoard({ tasks, clients, ...card }: TaskBoardProps): JSX.Element {
  const [over, setOver] = useState<TaskStatus | undefined>(undefined)
  const { selectedId, onMove, ...shared } = card
  return (
    <div className="grid min-h-0 flex-1 auto-rows-fr grid-cols-[repeat(3,minmax(240px,1fr))] gap-3 overflow-auto px-6 py-4">
      {TASK_STATUSES.map((status) => {
        const { label, color } = STATUS_LOOK[status]
        const cards = tasks.filter((task) => taskStatus(task) === status).sort(byDueDate)
        return (
          <section
            key={status}
            aria-labelledby={`tasks-${status}`}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes(DRAG_TYPE)) return
              event.preventDefault()
              setOver(status)
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setOver(undefined)
              }
            }}
            onDrop={(event) => {
              setOver(undefined)
              const id = event.dataTransfer.getData(DRAG_TYPE)
              const task = tasks.find((candidate) => candidate.id === id)
              if (task === undefined) return
              event.preventDefault()
              if (taskStatus(task) !== status) onMove(task, status)
            }}
            className={cn(
              "flex min-w-0 flex-col gap-2 rounded-xl border border-line-1 bg-surface-block p-3",
              over === status && "border-(--line-strong)",
            )}
          >
            <h2
              id={`tasks-${status}`}
              className="m-0 flex items-center gap-2 px-1 text-sm font-semibold"
            >
              <Dot color={color} />
              {label}
              <span className="font-mono text-xs font-normal text-(--ink-250)">{cards.length}</span>
            </h2>
            {cards.length === 0 ? (
              <p className="m-0 rounded-lg border border-dashed border-line-1 py-4 text-center text-xs text-(--ink-250)">
                Suelta una tarea aquí
              </p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {cards.map((task) => (
                  <TaskCard
                    key={task.id}
                    {...shared}
                    task={task}
                    client={clients.find((client) => client.id === task.clientId)}
                    selected={task.id === selectedId}
                    onMove={onMove}
                  />
                ))}
              </ul>
            )}
          </section>
        )
      })}
    </div>
  )
}
