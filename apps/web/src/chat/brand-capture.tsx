import type {
  CapturedPost,
  CaptureOutcome,
  ReferenceSource,
  SocialNetwork,
} from "@aivora/contracts"
import { BookmarkPlus, Check, X } from "lucide-react"
import { type JSX, useState } from "react"

import { updateDraft } from "@/clients/brand/brand-model"
import { saveBrandPost } from "@/clients/brand/brand-store"
import { useClients } from "@/clients/clients-context"
import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useActiveConversation } from "@/layout/conversation-context"
import { cn } from "@/lib/utils"

import { focusComposer, NEW_THREAD_KEY, useNewChat } from "./new-chat-context"

export interface CaptureResult {
  readonly saved: readonly CapturedPost[]
  readonly completed: number
  readonly repeated: number
  readonly problem?: string
}

export interface CaptureChoice {
  readonly network: SocialNetwork
  readonly posts: readonly CapturedPost[]
  readonly picked: ReadonlySet<number>
}

const SOURCE_CLASS = "text-(--ink-200) data-[state=on]:text-foreground"
const SAVE_FAILED = "No se pudo capturar la página. Inténtalo de nuevo."

function missing({ gaps }: CapturedPost): readonly string[] {
  const absent = [
    ...(gaps.includes("text") ? ["el texto original"] : []),
    ...(gaps.includes("link") ? ["el enlace"] : []),
  ].join(" y ")
  return [
    ...(gaps.includes("image")
      ? ["No reconocí la imagen, así que guardé una captura de lo que se ve."]
      : []),
    ...(gaps.includes("whole") ? ["La imagen no se veía entera."] : []),
    ...(absent === "" ? [] : [`Falta ${absent}.`]),
    ...(gaps.includes("rest")
      ? ["El texto está cortado. Ábrelo entero en la página y guárdala otra vez."]
      : []),
  ]
}

export function resultLines({
  saved,
  completed,
  repeated,
  problem,
}: CaptureResult): readonly string[] {
  const [only] = saved
  const untold = saved.filter(({ gaps }) => gaps.includes("text")).length
  const partial = saved.filter(({ gaps }) => gaps.includes("whole")).length
  const details =
    saved.length === 1 && only !== undefined
      ? missing(only)
      : [
          ...(untold === 0
            ? []
            : [
                `${untold} sin texto original. Para añadirlo, abre la publicación y guárdala otra vez.`,
              ]),
          ...(partial === 0 ? [] : [`${partial} no se veían enteras.`]),
        ]
  return [
    ...(saved.length === 0
      ? []
      : [
          saved.length === 1
            ? "Guardada en la marca."
            : `${saved.length} publicaciones guardadas en la marca.`,
        ]),
    ...(completed === 0
      ? []
      : [completed === 1 ? "Completé una que ya tenías." : `Completé ${completed} que ya tenías.`]),
    ...(repeated === 0
      ? []
      : [repeated === 1 ? "Ya estaba en la marca." : `${repeated} ya estaban en la marca.`]),
    ...details,
    ...(problem === undefined ? [] : [problem]),
  ]
}

export interface BrandCaptureProps {
  readonly source: ReferenceSource
  readonly busy: boolean
  readonly choice: CaptureChoice | null
  readonly result: CaptureResult | null
  readonly onSource: (source: ReferenceSource) => void
  readonly onCapture: () => void
  readonly onPick: (picked: ReadonlySet<number>) => void
  readonly onSave: () => void
  readonly onCancel: () => void
  readonly onUpdate: () => void
  readonly onDismiss: () => void
}

export function BrandCaptureBar({
  source,
  busy,
  choice,
  result,
  onSource,
  onCapture,
  onSave,
  onCancel,
  onUpdate,
  onDismiss,
}: BrandCaptureProps): JSX.Element {
  const changed = result !== null && result.saved.length + result.completed > 0
  return (
    <div className="flex shrink-0 flex-col border-b border-line-subtle" data-slot-name="capture">
      <div className="flex items-center gap-2 px-3 py-2">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={source}
          disabled={busy}
          aria-label="De quién es la publicación"
          onValueChange={(next) => {
            if (next === "own" || next === "inspiration") onSource(next)
          }}
        >
          <ToggleGroupItem value="own" className={SOURCE_CLASS}>
            Del cliente
          </ToggleGroupItem>
          <ToggleGroupItem value="inspiration" className={SOURCE_CLASS}>
            Inspiración
          </ToggleGroupItem>
        </ToggleGroup>
        <div className="ml-auto flex items-center gap-2">
          {choice === null ? (
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onCapture}>
              <BookmarkPlus aria-hidden="true" className="size-4" />
              {busy ? "Guardando…" : "Guardar en la marca"}
            </Button>
          ) : (
            <>
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
                Cancelar
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busy || choice.picked.size === 0}
                onClick={onSave}
              >
                {busy
                  ? "Guardando…"
                  : choice.picked.size === 0
                    ? "Guardar"
                    : `Guardar ${choice.picked.size}`}
              </Button>
            </>
          )}
        </div>
      </div>
      {result === null ? null : (
        <div
          role="status"
          className="flex items-start gap-2 border-t border-line-subtle bg-surface-card py-3 pr-3 pl-4"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1 pt-1">
            {resultLines(result).map((line, index) => (
              <p
                key={line}
                className={cn("m-0", index === 0 ? "text-sm" : "text-xs text-(--ink-150)")}
              >
                {line}
              </p>
            ))}
          </div>
          {changed ? (
            <Button type="button" variant="outline" size="sm" onClick={onUpdate}>
              Actualizar la marca
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Cerrar el aviso"
            className="text-(--ink-200)"
            onClick={onDismiss}
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
        </div>
      )}
    </div>
  )
}

export function BrandCaptureChoice({
  choice: { posts, picked },
  busy,
  onPick,
}: {
  readonly choice: CaptureChoice
  readonly busy: boolean
  readonly onPick: BrandCaptureProps["onPick"]
}): JSX.Element {
  const all = picked.size === posts.length
  return (
    <section
      aria-label="Publicaciones visibles"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto bg-background p-4"
      data-slot-name="capture-choice"
    >
      <div className="flex items-center gap-2">
        <h2 className="m-0 flex-1 text-base font-semibold">¿Cuáles guardo?</h2>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => onPick(new Set(all ? [] : posts.keys()))}
        >
          {all ? "Quitar todas" : "Elegir todas"}
        </Button>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {posts.map(({ image, text, link }, index) => {
          const chosen = picked.has(index)
          return (
            <button
              key={link ?? index}
              type="button"
              aria-pressed={chosen}
              aria-label={`Publicación ${index + 1}: ${text === "" ? "sin texto" : text.slice(0, 80)}`}
              disabled={busy}
              onClick={() => {
                const next = new Set(picked)
                if (!next.delete(index)) next.add(index)
                onPick(next)
              }}
              className={cn(
                "flex min-w-0 cursor-pointer flex-col gap-2 rounded-lg border border-line-2 bg-surface-card p-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                chosen && "border-brand bg-brand-tint",
              )}
            >
              <span className="relative block">
                <img
                  src={`data:image/png;base64,${image}`}
                  alt=""
                  className="block h-36 w-full rounded-md bg-surface-media object-cover"
                />
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute top-2 right-2 flex size-6 items-center justify-center rounded-md border",
                    chosen
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-white bg-black/60",
                  )}
                >
                  {chosen ? <Check className="size-4" /> : null}
                </span>
              </span>
              <span className="truncate text-xs text-(--ink-150)">
                {text === "" ? "Sin texto" : text}
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

async function capturePage(clientId: string): Promise<CaptureOutcome> {
  try {
    return (await window.aivora?.browser.capture?.(clientId)) ?? { ok: false, message: SAVE_FAILED }
  } catch {
    return { ok: false, message: SAVE_FAILED }
  }
}

const NOTHING_SAVED: CaptureResult = { saved: [], completed: 0, repeated: 0 }

export function useBrandCapture(clientId: string): BrandCaptureProps {
  const [source, setSource] = useState<ReferenceSource>("own")
  const [busy, setBusy] = useState(false)
  const [choice, setChoice] = useState<CaptureChoice | null>(null)
  const [result, setResult] = useState<CaptureResult | null>(null)
  const { clients } = useClients()
  const { activeConversationId } = useActiveConversation()
  const { draftOf, setDraft } = useNewChat()

  const save = async (network: SocialNetwork, posts: readonly CapturedPost[]): Promise<void> => {
    let next = NOTHING_SAVED
    for (const post of posts) {
      const { image, text, link } = post
      const value = {
        kind: "reference",
        source,
        network,
        text,
        ...(link === undefined ? {} : { link }),
      } as const
      const answer = await saveBrandPost({ clientId, value, image })
      if (!answer.ok) {
        next = { ...next, problem: answer.message }
        break
      }
      next =
        answer.outcome === "saved"
          ? { ...next, saved: [...next.saved, post] }
          : { ...next, [answer.outcome]: next[answer.outcome] + 1 }
    }
    setResult(next)
  }

  const during = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setResult(null)
    await work()
    setBusy(false)
  }

  return {
    source,
    busy,
    choice,
    result,
    onSource: setSource,
    onCapture: () =>
      void during(async () => {
        const captured = await capturePage(clientId)
        if (!captured.ok) setResult({ ...NOTHING_SAVED, problem: captured.message })
        else if (captured.choose) setChoice({ ...captured, picked: new Set() })
        else await save(captured.network, captured.posts)
      }),
    onPick: (picked) => setChoice((current) => current && { ...current, picked }),
    onSave: () =>
      void during(async () => {
        if (choice === null) return
        await save(
          choice.network,
          choice.posts.filter((_post, index) => choice.picked.has(index)),
        )
        setChoice(null)
      }),
    onCancel: () => setChoice(null),
    onUpdate: () => {
      const thread = activeConversationId ?? NEW_THREAD_KEY
      const draft = draftOf(thread).trimEnd()
      const name = clients.find(({ id }) => id === clientId)?.name ?? "este cliente"
      setDraft(thread, draft === "" ? updateDraft(name) : `${draft}\n\n${updateDraft(name)}`)
      setResult(null)
      requestAnimationFrame(focusComposer)
    },
    onDismiss: () => setResult(null),
  }
}
