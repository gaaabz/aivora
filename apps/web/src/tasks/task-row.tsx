import { type Client, isTaskDone, type Task } from "@aivora/contracts"
import type { JSX } from "react"

import { Checkbox } from "@/components/ui/checkbox"
import { cn } from "@/lib/utils"

import { FromChat, TaskClient, TaskPriorityMark } from "./task-marks"
import { dueColor, dueLabel, isFromChat } from "./tasks-model"

export function taskCheckboxId(taskId: string): string {
  return `task-${taskId}`
}

export interface TaskRowProps {
  readonly task: Task
  readonly client: Client | undefined
  readonly today: string
  readonly selected: boolean
  readonly onSelect: (taskId: string) => void
  readonly onToggle: (task: Task) => void
}

export function TaskRow({
  task,
  client,
  today,
  selected,
  onSelect,
  onToggle,
}: TaskRowProps): JSX.Element {
  const done = isTaskDone(task)
  return (
    <li
      data-slot-name="task"
      className={cn(
        "relative grid min-h-11 grid-cols-[16px_minmax(0,1fr)_minmax(0,140px)_104px_64px] items-center gap-3 px-4 py-2 hover:bg-surface-control",
        selected && "bg-surface-control",
      )}
    >
      <Checkbox
        id={taskCheckboxId(task.id)}
        checked={done}
        aria-label={`Completada: ${task.title}`}
        onCheckedChange={() => onToggle(task)}
        className="relative z-10"
      />
      <span className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          aria-pressed={selected}
          title={task.title}
          onClick={() => onSelect(task.id)}
          className={cn(
            "min-w-0 truncate text-left text-sm outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset",
            done && "text-(--ink-250) line-through",
          )}
        >
          {task.title}
        </button>
        {isFromChat(task) ? <FromChat /> : null}
      </span>
      <TaskClient task={task} client={client} />
      <span className="text-xs" style={{ color: dueColor(task, today) }}>
        {dueLabel(task, today)}
      </span>
      <TaskPriorityMark task={task} />
    </li>
  )
}
