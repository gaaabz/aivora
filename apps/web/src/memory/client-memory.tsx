import {
  MAX_MEMORY_QUERY_LENGTH,
  type MemoryBridge,
  type MemoryEntriesOutcome,
  type MemoryEntriesRequest,
  type MemoryEntry,
  type MemoryEntryRef,
} from "@aivora/contracts"
import { Trash2 } from "lucide-react"
import type { JSX } from "react"
import { useCallback, useEffect, useId, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

import { NO_MEMORY_BRIDGE_MESSAGE, readMemoryBridge } from "./memory-status"

const SEARCH_DELAY_MS = 250
const FORGET_ALL_TEXT =
  "Se borrará de la memoria todo lo de esta lista, también la copia guardada de la última actualización. No se puede deshacer. Lo escrito en los chats sigue en esos chats."

export type Forgettable = MemoryEntryRef | "all"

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

function Entry({
  entry,
  disabled,
  onForget,
}: {
  readonly entry: MemoryEntry
  readonly disabled: boolean
  readonly onForget: () => void
}): JSX.Element {
  const { kind, title, text, at } = entry
  const date = new Date(at).toLocaleDateString("es", { dateStyle: "medium" })
  return (
    <li className="flex items-start gap-2 border-t border-white/5 py-3 pr-2 pl-3 first:border-t-0">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {title === undefined ? null : (
          <span className="text-sm font-medium wrap-anywhere text-[#EDEDEF]">{title}</span>
        )}
        <span className="text-sm whitespace-pre-wrap wrap-anywhere text-[#D4D4D8]">{text}</span>
        <span className="text-xs text-[#A1A1AA]">
          {`${kind === "memory" ? "Recuerdo" : "Mensaje tuyo"} · ${date}`}
        </span>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        aria-label={`Borrar: ${(title ?? text).slice(0, 60)}`}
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
  readonly onQuery: (query: string) => void
  readonly onConfirming: (confirming: boolean) => void
  readonly onForget: (what: Forgettable) => void
}

export function ClientMemoryView({
  title,
  desc,
  outcome,
  query,
  confirming,
  busy,
  onQuery,
  onConfirming,
  onForget,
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
      {outcome?.ok === true && (total > 0 || searching) ? (
        <Input
          type="search"
          value={query}
          maxLength={MAX_MEMORY_QUERY_LENGTH}
          aria-label={`Buscar en: ${title}`}
          placeholder="Buscar"
          onChange={(event) => onQuery(event.target.value)}
          className="rounded-lg border-white/10 bg-[#141416] px-3 text-sm text-[#EDEDEF]"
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
              onForget={() => onForget({ kind: entry.kind, id: entry.id })}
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
  const latest = useRef(0)

  const ask = useCallback(
    async (text: string, forget?: Forgettable) => {
      latest.current += 1
      const turn = latest.current
      const answer = await askEntries(
        readMemoryBridge((globalThis as { aivora?: unknown }).aivora),
        {
          ...(clientId === undefined ? {} : { clientId }),
          query: text,
          ...(forget === undefined ? {} : { forget }),
        },
      )
      if (turn === latest.current) setOutcome(answer)
    },
    [clientId],
  )

  useEffect(() => {
    const timer = setTimeout(() => void ask(query), query === "" ? 0 : SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [ask, query])

  const forget = async (what: Forgettable): Promise<void> => {
    setBusy(true)
    await ask(query, what)
    setBusy(false)
    setConfirming(false)
  }

  return (
    <ClientMemoryView
      title={title}
      desc={desc}
      outcome={outcome}
      query={query}
      confirming={confirming}
      busy={busy}
      onQuery={setQuery}
      onConfirming={setConfirming}
      onForget={(what) => void forget(what)}
    />
  )
}
