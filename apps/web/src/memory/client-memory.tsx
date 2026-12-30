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

import {
  discardLessons,
  editLesson,
  type LessonEdits,
  useClientWork,
} from "@/clients/client-drafts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"

import { NO_MEMORY_BRIDGE_MESSAGE, readMemoryBridge } from "./memory-status"

const SEARCH_DELAY_MS = 250
const FORGET_ALL_TEXT =
  "Se borrará de la memoria todo lo de esta lista, también la copia guardada de la última actualización. No se puede deshacer. Lo escrito en los chats sigue en esos chats."

const FORGET_CLIENT_TEXT =
  "Se borrará de la memoria todo lo de este cliente: las lecciones por aprobar, las aprobadas y los recuerdos, también la copia guardada de la última actualización. No se puede deshacer. Lo escrito en los chats sigue en esos chats."

const LESSONS_TEXT =
  "Aprobar una lección decide si se podrá compartir. Aivora recuerda también las pendientes."
const FIELD_CLASS = "rounded-lg border-white/10 bg-[#141416] px-3 text-sm text-[#EDEDEF]"

export type MemoryView = NonNullable<MemoryEntriesRequest["view"]>

const VIEWS: readonly {
  readonly id: MemoryView
  readonly label: string
  readonly empty: string
}[] = [
  { id: "pending", label: "Por aprobar", empty: "No hay lecciones por aprobar." },
  { id: "approved", label: "Lecciones aprobadas", empty: "Todavía no hay lecciones aprobadas." },
  { id: "memories", label: "Recuerdos", empty: "Todavía no hay recuerdos." },
]

export function firstView(counts: Readonly<Record<MemoryView, number>>): MemoryView {
  return VIEWS.find(({ id }) => counts[id] > 0)?.id ?? "pending"
}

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
          className={`${FIELD_CLASS} min-h-28`}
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
  readonly view: MemoryView | undefined
  readonly outcome: MemoryEntriesOutcome | undefined
  readonly query: string
  readonly confirming: boolean
  readonly busy: boolean
  readonly editing: LessonEdits
  readonly onView: (view: MemoryView) => void
  readonly onQuery: (query: string) => void
  readonly onConfirming: (confirming: boolean) => void
  readonly onForget: (what: Forgettable) => void
  readonly onApprove: (lesson: MemoryLessonRef) => void
  readonly onEditing: (id: number, edit: MemoryLessonEdit | undefined) => void
  readonly onEdit: (edit: MemoryLessonEdit) => void
}

export function ClientMemoryView({
  title,
  desc,
  view,
  outcome,
  query,
  confirming,
  busy,
  editing,
  onView,
  onQuery,
  onConfirming,
  onForget,
  onApprove,
  onEditing,
  onEdit,
}: ClientMemoryViewProps): JSX.Element {
  const id = useId()
  const answer = outcome?.ok === true ? outcome : undefined
  const entries = answer?.entries ?? []
  const total = answer?.total ?? 0
  const counts = answer?.counts ?? { pending: 0, approved: 0, memories: 0 }
  const stored = counts.pending + counts.approved + counts.memories
  const searching = query.trim() !== ""
  const shown = VIEWS.find((candidate) => candidate.id === view)
  const hidden =
    answer === undefined
      ? []
      : [...editing.values()].filter(
          (edit) => !entries.some((entry) => entry.lesson !== undefined && entry.id === edit.id),
        )
  const list = (
    <>
      {hidden.map((edit) => (
        <div
          key={edit.id}
          className="flex items-center gap-3 rounded-lg border border-white/7 px-3 py-2"
        >
          <span className="min-w-0 flex-1 text-xs wrap-anywhere text-[#FCD34D]">
            {`Tienes a medio editar «${edit.title}», que no aparece en esta lista.`}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => onEditing(edit.id, undefined)}
          >
            Descartar cambios
          </Button>
        </div>
      ))}
      {total > 0 || (answer !== undefined && searching) ? (
        <Input
          type="search"
          value={query}
          maxLength={MAX_MEMORY_QUERY_LENGTH}
          aria-label={`Buscar en: ${shown?.label ?? title}`}
          placeholder="Buscar"
          onChange={(event) => onQuery(event.target.value)}
          className={FIELD_CLASS}
        />
      ) : null}
      {answer !== undefined && total === 0 ? (
        <p role="status" className="text-xs text-[#A1A1AA]">
          {searching ? "No hay resultados." : (shown?.empty ?? "Todavía no hay nada guardado.")}
        </p>
      ) : null}
      {entries.length === 0 ? null : (
        <ul
          aria-label={shown?.label ?? title}
          className="rounded-xl border border-white/7 bg-[#121214]"
        >
          {entries.map((entry) => (
            <Entry
              key={`${entry.kind}-${entry.id}`}
              entry={entry}
              disabled={busy}
              editing={editing.get(entry.id)}
              onForget={() => onForget({ kind: entry.kind, id: entry.id })}
              onApprove={onApprove}
              onEditing={(edit) => onEditing(entry.id, edit)}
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
    </>
  )
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3" data-slot-name="client-memory">
      <div className="flex flex-col gap-1">
        <h3 id={id} className="text-sm font-medium text-[#EDEDEF]">
          {title}
        </h3>
        <p className="text-xs text-[#A1A1AA]">{desc}</p>
        {view === undefined ? null : <p className="text-xs text-[#A1A1AA]">{LESSONS_TEXT}</p>}
      </div>
      {outcome?.ok === false ? (
        <p role="alert" className="text-sm text-[#FCA5A5]">
          {outcome.message}
        </p>
      ) : null}
      {answer?.remains === undefined ? null : (
        <p role="alert" className="text-sm text-[#FCD34D]">
          {answer.remains}
        </p>
      )}
      {answer?.refusal === undefined ? null : (
        <p role="alert" className="text-sm text-[#FCA5A5]">
          {answer.refusal}
        </p>
      )}
      {view === undefined || answer === undefined ? (
        list
      ) : (
        <Tabs value={view} onValueChange={(next) => onView(next as MemoryView)} className="gap-3">
          <TabsList
            aria-label={title}
            className="flex-wrap justify-start group-data-[orientation=horizontal]/tabs:h-auto"
          >
            {VIEWS.map((candidate) => (
              <TabsTrigger
                key={candidate.id}
                value={candidate.id}
                className="h-7 flex-none px-3 phone:px-2"
              >
                {candidate.label}
                <span className="text-xs tabular-nums">{counts[candidate.id]}</span>
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value={view} className="flex flex-col gap-3">
            {list}
          </TabsContent>
        </Tabs>
      )}
      {stored === 0 || searching ? null : confirming ? (
        <fieldset
          aria-label="Borrar todo"
          aria-describedby={`${id}-confirm`}
          className="flex flex-col gap-3 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-3"
        >
          <p id={`${id}-confirm`} className="text-sm text-[#EDEDEF]">
            {view === undefined ? FORGET_ALL_TEXT : FORGET_CLIENT_TEXT}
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

interface Shown {
  readonly view: MemoryView
  readonly outcome: MemoryEntriesOutcome
}

export function ClientMemory({ clientId, title, desc }: ClientMemoryProps): JSX.Element {
  const [shown, setShown] = useState<Shown>()
  const [view, setView] = useState<MemoryView>("pending")
  const [query, setQuery] = useState("")
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const { lessons } = useClientWork(clientId ?? "")
  const chosen = useRef(false)
  const latest = useRef(0)

  const ask = useCallback(
    async (text: string, change: MemoryChange = {}) => {
      latest.current += 1
      const turn = latest.current
      const answer = await askEntries(
        readMemoryBridge((globalThis as { aivora?: unknown }).aivora),
        { ...(clientId === undefined ? {} : { clientId, view }), query: text, ...change },
      )
      const done = answer.ok && answer.refusal === undefined
      if (turn !== latest.current) return done
      if (clientId !== undefined && answer.ok && !chosen.current) {
        chosen.current = true
        const first = firstView(answer.counts)
        if (first !== view) {
          setView(first)
          return done
        }
      }
      setShown((previous) => ({ view, outcome: afterChange(previous?.outcome, answer, change) }))
      return done
    },
    [clientId, view],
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
    if (!done || clientId === undefined) return
    const { forget, edit } = change
    if (forget === "all") discardLessons(clientId)
    else if (forget?.kind === "memory") editLesson(clientId, forget.id, undefined)
    else if (edit !== undefined) editLesson(clientId, edit.id, undefined)
  }

  return (
    <ClientMemoryView
      title={title}
      desc={desc}
      view={clientId === undefined ? undefined : (shown?.view ?? view)}
      outcome={shown?.outcome}
      query={query}
      confirming={confirming}
      busy={busy}
      editing={lessons}
      onView={setView}
      onQuery={setQuery}
      onConfirming={setConfirming}
      onForget={(forget) => void apply({ forget })}
      onApprove={(approve) => void apply({ approve })}
      onEditing={(id, edit) => {
        if (clientId !== undefined) editLesson(clientId, id, edit)
      }}
      onEdit={(edit) => void apply({ edit })}
    />
  )
}
