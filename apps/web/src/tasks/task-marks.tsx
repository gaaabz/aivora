import { type Client, type Task, taskPriority } from "@aivora/contracts"
import { MessageSquare } from "lucide-react"
import type { JSX } from "react"

import { ClientAvatar } from "@/clients/client-avatar"
import { MISSING_CLIENT_LABEL, NO_CLIENT_LABEL } from "@/clients/client-choice"

import { PRIORITY_LOOK } from "./tasks-model"

export function Dot({ color }: { readonly color: string }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="size-2 shrink-0 rounded-full"
      style={{ background: color }}
    />
  )
}

export function TaskPriorityMark({ task }: { readonly task: Task }): JSX.Element {
  const { label, color } = PRIORITY_LOOK[taskPriority(task)]
  return (
    <span className="flex items-center gap-2 text-xs text-(--ink-200)">
      <Dot color={color} />
      <span className="sr-only">Prioridad </span>
      {label}
    </span>
  )
}

export function TaskClient({
  task,
  client,
}: {
  readonly task: Task
  readonly client: Client | undefined
}): JSX.Element {
  const name =
    client?.name ?? (task.clientId === undefined ? NO_CLIENT_LABEL : MISSING_CLIENT_LABEL)
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs text-(--ink-200)">
      {client === undefined ? null : <ClientAvatar client={client} className="size-5" />}
      <span className="truncate" title={name}>
        {name}
      </span>
    </span>
  )
}

export function FromChat(): JSX.Element {
  return (
    <span title="Creada desde el chat" className="flex shrink-0 text-(--ink-250)">
      <MessageSquare aria-hidden="true" className="size-3" />
      <span className="sr-only">Creada desde el chat</span>
    </span>
  )
}
