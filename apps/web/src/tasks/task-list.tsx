import type { Client, Task } from "@aivora/contracts"
import { type JSX, useState } from "react"

import { Input } from "@/components/ui/input"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

import { TaskRow } from "./task-row"
import {
  byDueDate,
  groupOf,
  matchesSearch,
  passesFilter,
  TASK_FILTERS,
  TASK_GROUPS,
  type TaskFilter,
} from "./tasks-model"

export interface TaskListProps {
  readonly tasks: readonly Task[]
  readonly clients: readonly Client[]
  readonly today: string
  readonly selectedId: string | undefined
  readonly onSelect: (taskId: string) => void
  readonly onToggle: (task: Task) => void
}

export function TaskList({
  tasks,
  clients,
  today,
  selectedId,
  onSelect,
  onToggle,
}: TaskListProps): JSX.Element {
  const [filter, setFilter] = useState<TaskFilter>("open")
  const [search, setSearch] = useState("")
  const clientOf = (task: Task): Client | undefined =>
    clients.find((client) => client.id === task.clientId)
  const shown = tasks
    .filter(
      (task) => passesFilter(task, filter, today) && matchesSearch(task, clientOf(task), search),
    )
    .sort(byDueDate)
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-6 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          type="single"
          spacing={2}
          aria-label="Filtrar tareas"
          value={filter}
          onValueChange={(value) => value !== "" && setFilter(value as TaskFilter)}
          className="flex-wrap"
        >
          {TASK_FILTERS.map(({ id, label }) => (
            <ToggleGroupItem
              key={id}
              value={id}
              variant="outline"
              className="h-7 gap-2 rounded-full px-3 text-xs font-normal"
            >
              {label}
              <span className="font-mono text-(--ink-250)">
                {tasks.filter((task) => passesFilter(task, id, today)).length}
              </span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Input
          type="search"
          aria-label="Buscar tarea"
          placeholder="Buscar tarea…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="ml-auto h-8 w-52 text-sm"
        />
      </div>
      {shown.length === 0 ? (
        <p role="status" className="m-0 py-10 text-center text-sm text-muted-foreground">
          Sin tareas en esta vista.
        </p>
      ) : null}
      {TASK_GROUPS.map(({ id, label, color }) => {
        const rows = shown.filter((task) => groupOf(task, today) === id)
        return rows.length === 0 ? null : (
          <section key={id} aria-labelledby={`tasks-${id}`} className="flex flex-col gap-2">
            <h2
              id={`tasks-${id}`}
              className="m-0 flex items-center gap-2 px-1 text-xs font-semibold"
              style={{ color }}
            >
              {label}
              <span className="font-mono font-normal text-(--ink-250)">{rows.length}</span>
            </h2>
            <ul className="m-0 shrink-0 list-none divide-y divide-line-1 overflow-hidden rounded-xl border border-line-1 bg-surface-block p-0">
              {rows.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  client={clientOf(task)}
                  today={today}
                  selected={task.id === selectedId}
                  onSelect={onSelect}
                  onToggle={onToggle}
                />
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
