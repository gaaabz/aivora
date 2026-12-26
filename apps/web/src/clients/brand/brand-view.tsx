import type { BrandSheet } from "@aivora/contracts"
import { History, ImagePlus, Images, MessageCircle, Type, X } from "lucide-react"
import { type JSX, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import { type ActOnBrand, EntryView } from "./brand-entry"
import {
  BRAND_SECTIONS,
  type BrandEntry,
  contentOf,
  ownReferences,
  proposalSummary,
  whenText,
} from "./brand-model"

const FONT_FILES = ".ttf,.otf,.woff2"
const BRAND_FILES = "image/*,.heic,.heif,.pdf,.docx,.txt,.md"

function FileButton({
  accept,
  multiple = false,
  disabled = false,
  onFiles,
  children,
}: {
  readonly accept: string
  readonly multiple?: boolean
  readonly disabled?: boolean
  readonly onFiles: (files: readonly File[]) => void
  readonly children: readonly JSX.Element[] | JSX.Element
}): JSX.Element {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        accept={accept}
        multiple={multiple}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])]
          event.target.value = ""
          if (files.length > 0) onFiles(files)
        }}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        {children}
      </Button>
    </>
  )
}

export interface BrandViewProps {
  readonly name: string
  readonly sheet: BrandSheet
  readonly busy: boolean
  readonly act: ActOnBrand
  readonly onTalk: () => void
  readonly onCheck: () => void
  readonly onFiles: (files: readonly File[]) => void
  readonly onFont: (file: File) => void
}

function Invitation({ onTalk, onFiles }: Pick<BrandViewProps, "onTalk" | "onFiles">): JSX.Element {
  const [over, setOver] = useState(false)
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dropping is an extra way to use the button inside
    <div
      data-slot-name="brand-invitation"
      onDragOver={(event) => {
        event.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault()
        setOver(false)
        const files = [...event.dataTransfer.files]
        if (files.length > 0) onFiles(files)
      }}
      className={cn(
        "flex flex-col items-center gap-4 rounded-xl border border-dashed border-line-strong px-6 py-16 text-center",
        over && "border-brand bg-brand-tint",
      )}
    >
      <h3 className="m-0 text-base font-semibold">Enséñame cómo es esta marca</h3>
      <p className="m-0 max-w-md text-(--ink-150)">
        Suelta aquí publicaciones suyas, el logo o un documento, o cuéntamelo con tus palabras.
        Aivora prepara la ficha y tú solo la revisas.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <FileButton accept={BRAND_FILES} multiple onFiles={onFiles}>
          <ImagePlus aria-hidden="true" className="size-4" />
          <>Elegir archivos</>
        </FileButton>
        <Button type="button" variant="outline" size="sm" onClick={onTalk}>
          <MessageCircle aria-hidden="true" className="size-4" />
          Contarlo en el chat
        </Button>
      </div>
      <span className="text-xs text-(--ink-200)">Hasta 10 archivos por mensaje.</span>
    </div>
  )
}

export function BrandView({
  name,
  sheet,
  busy,
  act,
  onTalk,
  onCheck,
  onFiles,
  onFont,
}: BrandViewProps): JSX.Element {
  const { confirmed, proposed } = contentOf(sheet)
  const own = ownReferences(sheet)
  const files = sheet.fonts.filter((font) => font.own)
  const [last] = sheet.versions.slice(-1)
  const first = confirmed.length === 0
  const comparable = confirmed.some(
    ({ value }) => value.kind === "reference" && value.source === "own",
  )
  if (first && proposed.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <Invitation onTalk={onTalk} onFiles={onFiles} />
        <Letters files={files} busy={busy} act={act} onFont={onFont} />
        {last === undefined ? null : <Restore at={last.at} busy={busy} act={act} />}
      </div>
    )
  }
  const sections = (entries: readonly BrandEntry[]): JSX.Element[] =>
    BRAND_SECTIONS.flatMap(({ title, kinds }) => {
      const shown = kinds.flatMap((kind) => entries.filter(({ value }) => value.kind === kind))
      return shown.length === 0
        ? []
        : [
            <section key={title} className="flex flex-col gap-3">
              <h3 className="m-0 text-base font-semibold">{title}</h3>
              <div className="flex flex-wrap gap-3">
                {shown.map((entry) => (
                  <EntryView
                    key={entry.proposalId ?? entry.id}
                    entry={entry}
                    sheet={sheet}
                    own={own}
                    sample={name}
                    busy={busy}
                    act={act}
                  />
                ))}
              </div>
            </section>,
          ]
    })
  return (
    <div className="flex flex-col gap-8">
      {comparable && proposed.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line-2 p-4">
          <span className="min-w-60 flex-1 text-(--ink-150)">
            Aivora recrea 2 o 3 publicaciones suyas y te las enseña junto a las originales.
          </span>
          <Button type="button" variant="outline" size="sm" onClick={onCheck}>
            <Images aria-hidden="true" className="size-4" />
            Comprobar la marca
          </Button>
        </div>
      ) : null}
      {proposed.length === 0 ? null : (
        <div className="sticky -top-px z-10 bg-surface-block pb-2">
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-info/40 bg-surface-input p-4">
            <div className="flex min-w-60 flex-1 flex-col gap-1">
              <h3 className="m-0 text-sm font-semibold">
                {first ? "Esto es lo que entendí. ¿Es así?" : "Hay cambios por revisar"}
              </h3>
              <span className="text-xs text-(--ink-150)">
                {`${proposalSummary(proposed, !first)}. Toca un dato para corregirlo.`}
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() =>
                void act({ kind: "accept", ids: proposed.map(({ proposalId = "" }) => proposalId) })
              }
            >
              Así es
            </Button>
          </div>
        </div>
      )}
      {sheet.doubts.length === 0 ? null : (
        <div className="flex flex-col gap-2 rounded-xl border border-line-2 p-4">
          <h3 className="m-0 text-sm font-semibold">Dudas</h3>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-(--ink-150)">
            {sheet.doubts.map((doubt) => (
              <li key={doubt}>{doubt}</li>
            ))}
          </ul>
        </div>
      )}
      {sections(proposed)}
      {proposed.length === 0 || first ? null : (
        <h2 className="m-0 border-t border-line-2 pt-6 text-lg font-semibold">Ya confirmado</h2>
      )}
      {sections(confirmed)}
      <div className="flex flex-col gap-4 border-t border-line-2 pt-4">
        <Letters files={files} busy={busy} act={act} onFont={onFont} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onTalk}>
            <MessageCircle aria-hidden="true" className="size-4" />
            Corregir en el chat
          </Button>
          <FileButton accept={BRAND_FILES} multiple onFiles={onFiles}>
            <ImagePlus aria-hidden="true" className="size-4" />
            <>Añadir publicaciones</>
          </FileButton>
          {last === undefined ? null : <Restore at={last.at} busy={busy} act={act} />}
        </div>
      </div>
    </div>
  )
}

function Restore({
  at,
  busy,
  act,
}: {
  readonly at: string
  readonly busy: boolean
  readonly act: ActOnBrand
}): JSX.Element {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={busy}
      className="self-start"
      onClick={() => void act({ kind: "restore", at })}
    >
      <History aria-hidden="true" className="size-4" />
      {`Volver a la versión anterior (${whenText(at)})`}
    </Button>
  )
}

function Letters({
  files,
  busy,
  act,
  onFont,
}: {
  readonly files: BrandSheet["fonts"]
  readonly busy: boolean
  readonly act: ActOnBrand
  readonly onFont: (file: File) => void
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <FileButton
        accept={FONT_FILES}
        disabled={busy}
        onFiles={([file]) => {
          if (file !== undefined) onFont(file)
        }}
      >
        <Type aria-hidden="true" className="size-4" />
        <>Subir letra del cliente</>
      </FileButton>
      {files.map(({ id, family, name }) => (
        <span
          key={id}
          title={name}
          className="flex min-h-8 items-center gap-1 rounded-md bg-surface-control pl-3 text-sm"
        >
          {family}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={busy}
            aria-label={`Quitar el archivo de la letra ${family} (${name})`}
            className="size-8 text-(--ink-200)"
            onClick={() => void act({ kind: "remove_font", id })}
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
        </span>
      ))}
      <span className="text-xs text-(--ink-200)">TTF, OTF o WOFF2</span>
    </div>
  )
}
