import {
  type Client,
  parseTaskContent,
  TASK_LIMITS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type Task,
  type TaskContent,
  type TaskPriority,
  type TaskStatus,
  type TasksOutcome,
  taskPriority,
  taskStatus,
} from "@aivora/contracts"
import type { FormEvent, JSX } from "react"
import { useId, useState } from "react"
import { es } from "react-day-picker/locale"

import { dateFromKey, dateKey } from "@/calendario/today"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

import { Dot } from "./task-marks"
import { dayLabel, PRIORITY_LOOK, STATUS_LOOK } from "./tasks-model"
import type { TasksStore } from "./tasks-store"

const NO_CLIENT = ":none"
const LABEL_CLASS = "text-sm font-medium text-[#EDEDEF]"
const FIELD_CLASS = "rounded-lg border-white/10 bg-[#141416] px-3 text-sm text-[#EDEDEF]"

export function saveTask(
  change: TasksStore["change"],
  { status, ...content }: TaskContent & { readonly status?: TaskStatus },
  target?: Pick<Task, "id" | "revision">,
): Promise<TasksOutcome> {
  const parsed = parseTaskContent(content)
  if (!parsed.ok) {
    return Promise.resolve({
      ok: false,
      refusal: { code: "malformed_request", message: parsed.error },
    })
  }
  const saved = { ...parsed.value, ...(status === undefined ? {} : { status }) }
  return change(
    target === undefined
      ? { kind: "create", ...saved }
      : { kind: "edit", taskId: target.id, revision: target.revision, ...saved },
  )
}

export interface TaskFormProps {
  readonly task?: Task | undefined
  readonly clients: readonly Client[]
  readonly today: string
  readonly change: TasksStore["change"]
  readonly onSaved: () => void
  readonly onClose: () => void
}

export function TaskForm({
  task,
  clients,
  today,
  change,
  onSaved,
  onClose,
}: TaskFormProps): JSX.Element {
  const id = useId()
  const [opened] = useState(task)
  const [title, setTitle] = useState(task?.title ?? "")
  const [notes, setNotes] = useState(task?.notes ?? "")
  const [clientId, setClientId] = useState(task?.clientId ?? NO_CLIENT)
  const [dueDate, setDueDate] = useState(task?.dueDate)
  const [choosingDay, setChoosingDay] = useState(false)
  const [priority, setPriority] = useState<TaskPriority>(
    task === undefined ? "medium" : taskPriority(task),
  )
  const [status, setStatus] = useState<TaskStatus>(task === undefined ? "todo" : taskStatus(task))
  const [error, setError] = useState<string | undefined>(undefined)
  const [stale, setStale] = useState(false)
  const [saving, setSaving] = useState(false)

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    const outcome = await saveTask(
      change,
      {
        title,
        notes,
        priority,
        status,
        ...(clientId === NO_CLIENT ? {} : { clientId }),
        ...(dueDate === undefined ? {} : { dueDate }),
      },
      stale ? task : opened,
    )
    setSaving(false)
    if (outcome.ok) {
      onSaved()
      return
    }
    setStale(outcome.refusal.code === "stale_revision")
    setError(outcome.refusal.message)
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <label htmlFor={`${id}-title`} className={LABEL_CLASS}>
          Título
        </label>
        <Input
          id={`${id}-title`}
          value={title}
          maxLength={TASK_LIMITS.titleLength}
          placeholder="¿Qué hay que hacer?"
          onChange={(event) => setTitle(event.target.value)}
          className={FIELD_CLASS}
        />
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor={`${id}-client`} className={LABEL_CLASS}>
          Cliente (opcional)
        </label>
        <Select value={clientId} onValueChange={setClientId}>
          <SelectTrigger id={`${id}-client`} className={`w-full ${FIELD_CLASS}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_CLIENT}>Sin cliente</SelectItem>
            {clients.map((client) => (
              <SelectItem key={client.id} value={client.id}>
                {client.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-2">
          <label htmlFor={`${id}-due`} className={LABEL_CLASS}>
            Vence (opcional)
          </label>
          <Popover open={choosingDay} onOpenChange={setChoosingDay}>
            <PopoverTrigger asChild>
              <Button
                id={`${id}-due`}
                type="button"
                variant="outline"
                className={`justify-start font-normal ${FIELD_CLASS}`}
              >
                {dueDate === undefined ? "Sin fecha" : dayLabel(dueDate, today)}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-auto p-2">
              <Calendar
                mode="single"
                locale={es}
                weekStartsOn={1}
                today={dateFromKey(today)}
                defaultMonth={dateFromKey(dueDate ?? today)}
                selected={dueDate === undefined ? undefined : dateFromKey(dueDate)}
                onSelect={(day: Date | undefined) => {
                  setDueDate(day === undefined ? undefined : dateKey(day))
                  setChoosingDay(false)
                }}
              />
              {dueDate === undefined ? null : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  onClick={() => {
                    setDueDate(undefined)
                    setChoosingDay(false)
                  }}
                >
                  Quitar fecha
                </Button>
              )}
            </PopoverContent>
          </Popover>
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor={`${id}-status`} className={LABEL_CLASS}>
            Estado
          </label>
          <Select value={status} onValueChange={(value) => setStatus(value as TaskStatus)}>
            <SelectTrigger id={`${id}-status`} className={`w-full ${FIELD_CLASS}`}>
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
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <span id={`${id}-priority`} className={LABEL_CLASS}>
          Prioridad
        </span>
        <ToggleGroup
          type="single"
          spacing={2}
          aria-labelledby={`${id}-priority`}
          value={priority}
          onValueChange={(value) => value !== "" && setPriority(value as TaskPriority)}
        >
          {TASK_PRIORITIES.map((option) => (
            <ToggleGroupItem
              key={option}
              value={option}
              variant="outline"
              className="h-8 gap-2 rounded-full px-3 text-sm font-normal"
            >
              <Dot color={PRIORITY_LOOK[option].color} />
              {PRIORITY_LOOK[option].label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor={`${id}-notes`} className={LABEL_CLASS}>
          Notas (opcional)
        </label>
        <Textarea
          id={`${id}-notes`}
          value={notes}
          maxLength={TASK_LIMITS.notesLength}
          onChange={(event) => setNotes(event.target.value)}
          className={`${FIELD_CLASS} max-h-60 min-h-24`}
        />
      </div>
      {error === undefined ? null : (
        <div
          role="alert"
          className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-sm text-[#FCA5A5]"
        >
          {error}
        </div>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          Guardar tarea
        </Button>
      </div>
    </form>
  )
}

export interface TaskDialogProps extends TaskFormProps {
  readonly open: boolean
}

export function TaskDialog({ open, ...form }: TaskDialogProps): JSX.Element {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) form.onClose()
      }}
    >
      <DialogContent className="max-h-[85vh] w-[min(520px,calc(100vw-2rem))] overflow-y-auto border-white/10 bg-[#101012] text-[#EDEDEF]">
        <DialogHeader>
          <DialogTitle>{form.task === undefined ? "Nueva tarea" : "Editar tarea"}</DialogTitle>
          <DialogDescription className="sr-only">
            Título, cliente, fecha, estado, prioridad y notas
          </DialogDescription>
        </DialogHeader>
        <TaskForm {...form} />
      </DialogContent>
    </Dialog>
  )
}
