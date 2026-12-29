import {
  MAX_MEMORY_QUERY_LENGTH,
  MEMORY_LESSON_LIMITS,
  type MemoryBridge,
  type MemoryEntriesOutcome,
  type MemoryEntriesRequest,
  type MemoryEntry,
  type MemoryEntryRef,
  type MemoryLesson,
  type MemoryLessonEdit,
  type MemoryLessonRef,
} from "@aivora/contracts"
import { Check, Pencil, Trash2 } from "lucide-react"
import type { FormEvent, JSX } from "react"
import { useCallback, useEffect, useId, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

import { NO_MEMORY_BRIDGE_MESSAGE, readMemoryBridge } from "./memory-status"

const SEARCH_DELAY_MS = 250
const FORGET_ALL_TEXT =
  "Se borrará de la memoria todo lo de esta lista, también la copia guardada de la última actualización. No se puede deshacer. Lo escrito en los chats sigue en esos chats."

const LESSONS_TEXT =
  "Aprobar una lección decide si se podrá compartir. Aivora recuerda también las pendientes."
const FIELD_CLASS = "rounded-lg border-white/10 bg-[#141416] px-3 text-sm text-[#EDEDEF]"

export type Forgettable = MemoryEntryRef | "all"

export type MemoryChange = Pick<MemoryEntriesRequest, "forget" | "approve" | "edit">

function dateOf(at: string): string {
  return new Date(at).toLocaleDateString("es", { dateStyle: "medium" })
}

export function lessonStatus({ state, approved }: MemoryLesson): string {
  if (approved === undefined) return "Pendiente"
  const approval = `${approved.author}, ${dateOf(approved.at)}`
  return state === "approved"
    ? `Aprobada · ${approval}`
    : `Pendiente · Se conserva la versión aprobada (${approval})`
}

export function afterChange(
  previous: MemoryEntriesOutcome | undefined,
  answer: MemoryEntriesOutcome,
  change: MemoryChange,
): MemoryEntriesOutcome {
  const reviewing = change.approve !== undefined || change.edit !== undefined
  return reviewing && !answer.ok && previous?.ok === true
    ? { ...previous, refusal: answer.message }
    : answer
}

export async function askEntries(
  bridge: MemoryBridge | undefined,
  request: MemoryEntriesRequest,
): Promise<MemoryEntriesOutcome> {
  if (bridge === undefined) return { ok: false, message: NO_MEMORY_BRIDGE_MESSAGE }
  try {
    return await bridge.memoryEntries(request)
  } catch {
    return { ok: false, message: "La memoria no respondió. Inténtalo de nuevo." }
  }
}

function LessonForm({
  edit,
  approved,
  disabled,
  onEditing,
  onEdit,
}: {
  readonly edit: MemoryLessonEdit
  readonly approved: boolean
  readonly disabled: boolean
  readonly onEditing: (edit: MemoryLessonEdit | undefined) => void
  readonly onEdit: (edit: MemoryLessonEdit) => void
}): JSX.Element {
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    onEdit(edit)
  }
  return (
    <li className="border-t border-white/5 p-3 first:border-t-0">
      <form onSubmit={submit} className="flex flex-col gap-2">
        <Input
          value={edit.title}
          autoFocus
          maxLength={MEMORY_LESSON_LIMITS.titleLength}
          aria-label="Título de la lección"
          onChange={(event) => onEditing({ ...edit, title: event.target.value })}
          className={FIELD_CLASS}
        />
        <Textarea
          value={edit.text}
          maxLength={MEMORY_LESSON_LIMITS.textLength}
          aria-label="Texto de la lección"
          onChange={(event) => onEditing({ ...edit, text: event.target.value })}
          className={`${FIELD_CLASS} max-h-60 min-h-28`}
        />
        {approved ? (
          <p className="text-xs text-[#A1A1AA]">Si la cambias, tendrás que aprobarla otra vez.</p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={disabled}
            className="h-8 rounded-lg px-3 text-[#D4D4D8]"
            onClick={() => onEditing(undefined)}
          >
            Cancelar
          </Button>
          <Button
            type="submit"
            disabled={disabled || edit.title.trim() === "" || edit.text.trim() === ""}
            className="h-8 rounded-lg px-3"
          >
            Guardar
          </Button>
        </div>
      </form>
    </li>
  )
}

function Entry({
  entry,
  disabled,
  editing,
  onForget,
  onApprove,
  onEditing,
  onEdit,
}: {
  readonly entry: MemoryEntry
  readonly disabled: boolean
  readonly editing: MemoryLessonEdit | undefined
  readonly onForget: () => void
  readonly onApprove: (lesson: MemoryLessonRef) => void
  readonly onEditing: (edit: MemoryLessonEdit | undefined) => void
  readonly onEdit: (edit: MemoryLessonEdit) => void
}): JSX.Element {
  const { kind, id, title, text, at, lesson } = entry
  const name = (title ?? text).slice(0, 60)
  if (lesson !== undefined && editing?.id === id) {
    return (
      <LessonForm
        edit={editing}
        approved={lesson.state === "approved"}
        disabled={disabled}
        onEditing={onEditing}
        onEdit={onEdit}
      />
    )
  }
  return (
    <li className="flex items-start gap-2 border-t border-white/5 py-3 pr-2 pl-3 first:border-t-0">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {title === undefined ? null : (
          <span className="text-sm font-medium wrap-anywhere text-[#EDEDEF]">{title}</span>
        )}
        <span className="text-sm whitespace-pre-wrap wrap-anywhere text-[#D4D4D8]">{text}</span>
        <span className="text-xs text-[#A1A1AA]">
          {`${kind === "memory" ? "Recuerdo" : "Mensaje tuyo"} · ${dateOf(at)}`}
        </span>
        {lesson === undefined ? null : (
          <span
            className={`text-xs ${lesson.state === "approved" ? "text-[#4ADE80]" : "text-[#FCD34D]"}`}
          >
            {lessonStatus(lesson)}
          </span>
        )}
      </div>
      {lesson?.state === "pending" ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          aria-label={`Aprobar: ${name}`}
          onClick={() => onApprove({ id, revision: lesson.revision })}
          className="flex-none border-white/9 bg-transparent text-[#D4D4D8]"
        >
          <Check aria-hidden="true" className="size-4" />
          Aprobar
        </Button>
      ) : null}
      {lesson === undefined ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled}
          aria-label={`Editar: ${name}`}
          onClick={() => onEditing({ id, revision: lesson.revision, title: title ?? "", text })}
          className="flex-none text-[#A1A1AA]"
        >
          <Pencil aria-hidden="true" className="size-4" />
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        aria-label={`${lesson === undefined ? "Borrar" : "Descartar"}: ${name}`}
        onClick={onForget}
        className="flex-none text-[#A1A1AA]"
      >
        <Trash2 aria-hidden="true" className="size-4" />
      </Button>
    </li>
  )
}

export interface ClientMemoryViewProps {
  readonly title: string
  readonly desc: string
  readonly outcome: MemoryEntriesOutcome | undefined
  readonly query: string
  readonly confirming: boolean
  readonly busy: boolean
  readonly editing: MemoryLessonEdit | undefined
  readonly onQuery: (query: string) => void
  readonly onConfirming: (confirming: boolean) => void
  readonly onForget: (what: Forgettable) => void
  readonly onApprove: (lesson: MemoryLessonRef) => void
  readonly onEditing: (edit: MemoryLessonEdit | undefined) => void
  readonly onEdit: (edit: MemoryLessonEdit) => void
}

export function ClientMemoryView({
  title,
  desc,
  outcome,
  query,
  confirming,
  busy,
  editing,
  onQuery,
  onConfirming,
  onForget,
  onApprove,
  onEditing,
  onEdit,
}: ClientMemoryViewProps): JSX.Element {
  const id = useId()
  const entries = outcome?.ok === true ? outcome.entries : []
  const total = outcome?.ok === true ? outcome.total : 0
  const searching = query.trim() !== ""
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-3 border-t border-white/7 pt-4"
      data-slot-name="client-memory"
    >
      <div className="flex flex-col gap-1">
        <h3 id={id} className="text-sm font-medium text-[#EDEDEF]">
          {title}
        </h3>
        <p className="text-xs text-[#A1A1AA]">{desc}</p>
        {entries.some(({ lesson }) => lesson !== undefined) ? (
          <p className="text-xs text-[#A1A1AA]">{LESSONS_TEXT}</p>
        ) : null}
      </div>
      {outcome?.ok === false ? (
        <p role="alert" className="text-sm text-[#FCA5A5]">
          {outcome.message}
        </p>
      ) : null}
      {outcome?.ok === true && outcome.remains !== undefined ? (
        <p role="alert" className="text-sm text-[#FCD34D]">
          {outcome.remains}
        </p>
      ) : null}
      {outcome?.ok === true && outcome.refusal !== undefined ? (
        <p role="alert" className="text-sm text-[#FCA5A5]">
          {outcome.refusal}
        </p>
      ) : null}
      {outcome?.ok === true && (total > 0 || searching) ? (
        <Input
          type="search"
          value={query}
          maxLength={MAX_MEMORY_QUERY_LENGTH}
          aria-label={`Buscar en: ${title}`}
          placeholder="Buscar"
          onChange={(event) => onQuery(event.target.value)}
          className={FIELD_CLASS}
        />
      ) : null}
      {outcome?.ok === true && total === 0 ? (
        <p role="status" className="text-xs text-[#A1A1AA]">
          {searching ? "No hay resultados." : "Todavía no hay nada guardado."}
        </p>
      ) : null}
      {entries.length === 0 ? null : (
        <ul
          aria-label={title}
          className="max-h-72 overflow-y-auto rounded-lg border border-white/7 bg-[#121214]"
        >
          {entries.map((entry) => (
            <Entry
              key={`${entry.kind}-${entry.id}`}
              entry={entry}
              disabled={busy}
              editing={editing}
              onForget={() => onForget({ kind: entry.kind, id: entry.id })}
              onApprove={onApprove}
              onEditing={onEditing}
              onEdit={onEdit}
            />
          ))}
        </ul>
      )}
      {total > entries.length ? (
        <p className="text-xs text-[#A1A1AA]">
          {`Se muestran ${entries.length} de ${total}. Usa la búsqueda para ver el resto.`}
        </p>
      ) : null}
      {total === 0 || searching ? null : confirming ? (
        <fieldset
          aria-label="Borrar todo"
          aria-describedby={`${id}-confirm`}
          className="flex flex-col gap-3 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-3"
        >
          <p id={`${id}-confirm`} className="text-sm text-[#EDEDEF]">
            {FORGET_ALL_TEXT}
          </p>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              autoFocus
              disabled={busy}
              className="h-8 rounded-lg px-3 text-[#D4D4D8]"
              onClick={() => onConfirming(false)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              className="h-8 rounded-lg px-3"
              onClick={() => onForget("all")}
            >
              Borrar todo
            </Button>
          </div>
        </fieldset>
      ) : (
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          className="h-8 self-start rounded-lg border-white/9 bg-transparent px-3 text-[#D4D4D8]"
          onClick={() => onConfirming(true)}
        >
          Borrar todo…
        </Button>
      )}
    </section>
  )
}

export interface ClientMemoryProps {
  readonly clientId?: string
  readonly title: string
  readonly desc: string
}

export function ClientMemory({ clientId, title, desc }: ClientMemoryProps): JSX.Element {
  const [outcome, setOutcome] = useState<MemoryEntriesOutcome>()
  const [query, setQuery] = useState("")
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<MemoryLessonEdit>()
  const latest = useRef(0)

  const ask = useCallback(
    async (text: string, change: MemoryChange = {}) => {
      latest.current += 1
      const turn = latest.current
      const answer = await askEntries(
        readMemoryBridge((globalThis as { aivora?: unknown }).aivora),
        {
          ...(clientId === undefined ? {} : { clientId }),
          query: text,
          ...change,
        },
      )
      if (turn === latest.current) setOutcome((previous) => afterChange(previous, answer, change))
      return answer.ok && answer.refusal === undefined
    },
    [clientId],
  )

  useEffect(() => {
    const timer = setTimeout(() => void ask(query), query === "" ? 0 : SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [ask, query])

  const apply = async (change: MemoryChange): Promise<void> => {
    setBusy(true)
    const done = await ask(query, change)
    setBusy(false)
    setConfirming(false)
    if (done && change.edit !== undefined) setEditing(undefined)
  }

  return (
    <ClientMemoryView
      title={title}
      desc={desc}
      outcome={outcome}
      query={query}
      confirming={confirming}
      busy={busy}
      editing={editing}
      onQuery={setQuery}
      onConfirming={setConfirming}
      onForget={(forget) => void apply({ forget })}
      onApprove={(approve) => void apply({ approve })}
      onEditing={setEditing}
      onEdit={(edit) => void apply({ edit })}
    />
  )
}
