import {
  BRAND_KINDS,
  type BrandAction,
  type BrandFont,
  type BrandSheet,
  type BrandValue,
  parseBrandValue,
} from "@aivora/contracts"
import { ArrowRight, Check, X } from "lucide-react"
import { type JSX, type ReactNode, useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { useImage } from "@/media/piece-image"

import {
  type BrandEntry,
  changedPart,
  fontOf,
  labelOf,
  ROLE_NAMES,
  sourceText,
  substituteText,
  summaryOf,
} from "./brand-model"
import { loadLetter } from "./brand-store"

export type ActOnBrand = (action: BrandAction) => Promise<boolean>

const VALUE_CLASS =
  "min-w-0 flex-1 cursor-pointer rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
const CHIPS = new Set(["word", "emoji", "hashtag"])
const CARDS = new Set(["color", "font", "logo", "reference"])

export function BrandPicture({
  clientId,
  id,
  alt,
  className,
}: {
  readonly clientId: string
  readonly id: string
  readonly alt: string
  readonly className?: string
}): JSX.Element {
  const image = useImage(clientId, id, "image/png")
  const shape = cn("w-full rounded-md bg-surface-media", className)
  return image.status === "ready" ? (
    <img src={image.src} alt={alt} className={cn("object-contain", shape)} />
  ) : (
    <span role="status" className={cn("flex items-center justify-center p-2 text-xs", shape)}>
      {image.status === "error" ? image.message : "Cargando…"}
    </span>
  )
}

function LetterSample({
  clientId,
  font,
  text,
}: {
  readonly clientId: string
  readonly font: BrandFont | undefined
  readonly text: string
}): JSX.Element {
  const [family, setFamily] = useState<string>()
  useEffect(() => {
    let live = true
    setFamily(undefined)
    if (font !== undefined) {
      loadLetter(clientId, font).then(
        (loaded) => live && setFamily(loaded),
        () => undefined,
      )
    }
    return () => {
      live = false
    }
  }, [clientId, font])
  return family === undefined ? (
    <span className="flex h-14 items-center text-xs text-(--ink-200)">
      La muestra aparece al instalar el navegador de diseño.
    </span>
  ) : (
    <span
      className="block h-14 truncate"
      style={{ fontFamily: `"${family}"`, fontSize: 36, lineHeight: "56px" }}
    >
      {text}
    </span>
  )
}

function Swatch({
  value,
}: {
  readonly value: Extract<BrandValue, { kind: "color" }>
}): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="block h-16 w-full rounded-md border border-line-2"
      style={{ background: value.hex }}
    />
  )
}

function ValueBody({
  value,
  sheet,
  sample,
}: {
  readonly value: BrandValue
  readonly sheet: BrandSheet
  readonly sample: string
}): JSX.Element {
  const { clientId, fonts } = sheet
  switch (value.kind) {
    case "color":
      return (
        <span className="flex flex-col gap-2">
          <Swatch value={value} />
          <span className="font-mono text-sm">{value.hex}</span>
          <span className="text-xs text-(--ink-150)">{value.text}</span>
        </span>
      )
    case "font": {
      const notice = substituteText(value, fonts)
      return (
        <span className="flex flex-col gap-1">
          <LetterSample clientId={clientId} font={fontOf(value, fonts)} text={sample} />
          <span className="font-medium">{`${ROLE_NAMES[value.role]}: ${value.family}`}</span>
          <span className="text-xs text-(--ink-150)">{value.text}</span>
          {notice === undefined ? null : <span className="text-xs text-warning">{notice}</span>}
        </span>
      )
    }
    case "logo":
      return (
        <span className="flex flex-col gap-2">
          <BrandPicture
            clientId={clientId}
            id={value.imageId}
            alt="Logo"
            className="h-28 bg-(--ink-150) p-3"
          />
          <span className="text-xs text-(--ink-150)">{value.text}</span>
        </span>
      )
    case "reference":
      return (
        <span className="flex flex-col gap-2">
          <BrandPicture
            clientId={clientId}
            id={value.imageId}
            alt={value.source === "own" ? "Publicación del cliente" : "Inspiración"}
            className="h-44"
          />
          {value.source === "own" ? null : (
            <span className="text-xs text-info-soft">Solo inspiración</span>
          )}
          <span className="line-clamp-2 text-xs text-(--ink-150)">{summaryOf(value)}</span>
        </span>
      )
    default: {
      const label = labelOf(value)
      return (
        <span className="text-sm">
          {label === undefined ? null : (
            <span className="mr-2 text-xs text-(--ink-200)">{label}</span>
          )}
          {value.kind === "phrase" ? `«${value.text}»` : value.text}
        </span>
      )
    }
  }
}

function Editor({
  entry,
  sheet,
  busy,
  act,
  onClose,
}: {
  readonly entry: BrandEntry
  readonly sheet: BrandSheet
  readonly busy: boolean
  readonly act: ActOnBrand
  readonly onClose: () => void
}): JSX.Element {
  const [value, setValue] = useState(entry.value)
  const [error, setError] = useState<string>()
  const save = async (): Promise<void> => {
    const parsed = parseBrandValue(value)
    if (!parsed.ok) {
      setError(parsed.error)
      return
    }
    if (await act({ kind: "save", id: entry.id, value: parsed.value })) onClose()
  }
  const { evidence } = entry
  return (
    <form
      className="flex w-full basis-full flex-col gap-3 rounded-xl border border-line-3 bg-surface-input p-4"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      {value.kind === "color" ? (
        <div className="flex gap-2">
          <input
            type="color"
            aria-label="Elegir color"
            value={/^#[0-9a-f]{6}$/i.test(value.hex) ? value.hex : "#000000"}
            onChange={(event) => setValue({ ...value, hex: event.target.value.toUpperCase() })}
            className="size-9 cursor-pointer rounded-md border border-line-3 bg-transparent"
          />
          <Input
            aria-label="Código del color"
            value={value.hex}
            maxLength={7}
            spellCheck={false}
            onChange={(event) => setValue({ ...value, hex: event.target.value })}
            className="w-32 font-mono"
          />
        </div>
      ) : null}
      {value.kind === "font" ? (
        <Select
          value={value.family}
          onValueChange={(family) => setValue({ ...value, family, seen: family })}
        >
          <SelectTrigger aria-label="Letra" className="w-64">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {[...new Set([value.family, ...sheet.fonts.map(({ family }) => family)])].map(
              (family) => (
                <SelectItem key={family} value={family}>
                  {family}
                </SelectItem>
              ),
            )}
          </SelectContent>
        </Select>
      ) : null}
      <Textarea
        autoFocus
        aria-label="Texto"
        value={value.text}
        maxLength={BRAND_KINDS[value.kind].length}
        onChange={(event) => setValue({ ...value, text: event.target.value })}
        className="max-h-60 min-h-16 text-sm"
      />
      {evidence.images.length === 0 ? null : (
        <div className="flex flex-col gap-2">
          <span className="text-xs text-(--ink-200)">
            {`Sale de aquí.${evidence.note === undefined ? "" : ` ${evidence.note}`}`}
          </span>
          <div className="flex flex-wrap gap-2">
            {evidence.images.map((id) => (
              <BrandPicture
                key={id}
                clientId={sheet.clientId}
                id={id}
                alt="Referencia de este dato"
                className="h-20 w-16"
              />
            ))}
          </div>
        </div>
      )}
      {value.kind !== "reference" || value.link === undefined ? null : (
        <a
          href={value.link}
          target="_blank"
          rel="noreferrer"
          className="self-start text-xs text-info-soft underline underline-offset-4"
        >
          Abrir la publicación original
        </a>
      )}
      {error === undefined ? null : (
        <p role="alert" className="m-0 text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="secondary" size="sm" disabled={busy}>
          Guardar
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        {entry.proposalId === undefined ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            className="ml-auto text-danger"
            onClick={() => {
              void act({ kind: "remove", id: entry.id }).then((done) => done && onClose())
            }}
          >
            Quitar
          </Button>
        ) : null}
      </div>
    </form>
  )
}

export interface EntryViewProps {
  readonly entry: BrandEntry
  readonly sheet: BrandSheet
  readonly own: ReadonlySet<string>
  readonly sample: string
  readonly busy: boolean
  readonly act: ActOnBrand
}

export function EntryView({ entry, sheet, own, sample, busy, act }: EntryViewProps): JSX.Element {
  const [editing, setEditing] = useState(false)
  const { value, evidence, proposalId, before, removal = false } = entry
  if (editing) {
    return (
      <Editor entry={entry} sheet={sheet} busy={busy} act={act} onClose={() => setEditing(false)} />
    )
  }
  const chip = CHIPS.has(value.kind)
  const card = CARDS.has(value.kind)
  const name = summaryOf(value).slice(0, 60)
  const body: ReactNode = (
    <>
      {before === undefined ? null : (
        <span className="mb-2 flex items-center gap-2 text-xs text-(--ink-200)">
          {before.kind === "color" ? (
            <span
              aria-hidden="true"
              className="size-5 flex-none rounded-sm border border-line-2"
              style={{ background: before.hex }}
            />
          ) : null}
          <del className="min-w-0 break-words">{changedPart(before, value)}</del>
          <ArrowRight aria-label="cambia a" className="size-4 flex-none" />
        </span>
      )}
      <span className={cn("block", removal && "line-through opacity-70")}>
        <ValueBody value={value} sheet={sheet} sample={sample} />
      </span>
      {chip || value.kind === "reference" ? null : (
        <span className="mt-1 block text-xs text-(--ink-200)">
          {removal ? "Propone quitarlo" : sourceText(evidence, own)}
        </span>
      )}
    </>
  )
  return (
    <div
      data-slot-name="brand-entry"
      className={cn(
        "flex min-w-0 gap-2",
        chip
          ? "min-h-8 items-center rounded-md bg-surface-control pr-1 pl-3"
          : card
            ? "flex-col rounded-xl border border-line-1 bg-surface-card p-3"
            : "w-full items-start py-1",
        value.kind === "color" && (before === undefined ? "w-40" : "w-64"),
        value.kind === "font" && "w-full sm:w-[calc(50%-6px)]",
        (value.kind === "logo" || value.kind === "reference") && "w-48",
        proposalId !== undefined && card && "border-info/40",
      )}
    >
      {removal ? (
        <div className="min-w-0 flex-1">{body}</div>
      ) : (
        <button
          type="button"
          aria-label={`Corregir: ${name}`}
          onClick={() => setEditing(true)}
          className={cn(VALUE_CLASS, chip && "min-h-8 pr-2", card && "flex-none")}
        >
          {body}
        </button>
      )}
      {proposalId === undefined ? null : (
        <span className={cn("flex flex-none gap-1", card && "mt-auto")}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={busy}
            aria-label={`Aceptar: ${name}`}
            className="size-8 text-success"
            onClick={() => void act({ kind: "accept", ids: [proposalId] })}
          >
            <Check aria-hidden="true" className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={busy}
            aria-label={`Descartar: ${name}`}
            className="size-8 text-(--ink-200)"
            onClick={() => void act({ kind: "reject", ids: [proposalId] })}
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
        </span>
      )}
    </div>
  )
}
