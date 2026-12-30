import type { BrowserViewBounds, Publication, PublicationStatus } from "@aivora/contracts"
import { PictureInPicture2 } from "lucide-react"
import { type JSX, useState } from "react"

import { useContentBounds } from "@/chat/browser-panel"
import { NETWORK_NAMES, NetworkTile } from "@/chat/network-tile"
import { Button } from "@/components/ui/button"
import { useBrowser } from "@/layout/browser-context"
import { isRemote } from "@/remote/only-on-computer"

import { FloatingBrowser, HiddenPublication } from "./floating-browser"
import { Evidence } from "./meta-publication"
import { PublicationRequestView } from "./publication-request"
import { usePublications } from "./publications-context"

const TITLES: Readonly<Record<PublicationStatus, string>> = {
  running: "Publicando en Meta…",
  published: "Publicada en Meta",
  scheduled_in_meta: "Programada en Meta",
  failed: "No se pudo publicar",
  doubtful: "Compruébalo en Meta",
  stopped: "Publicación detenida",
}

function stepTime(at: string): string {
  return new Date(at).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" })
}

export interface PublicationPanelViewProps {
  readonly publication: Publication
  readonly stopping: boolean
  readonly error?: string | undefined
  readonly onStop: () => void
  readonly onFloat?: () => void
  readonly onClose: () => void
  readonly remote?: boolean
  readonly onUsePage?: (name?: string) => void
  readonly onRelink?: () => void
  readonly onContentBounds?: (bounds: BrowserViewBounds | null) => void
}

export function PublicationPanelView({
  publication,
  stopping,
  error,
  onStop,
  onFloat,
  onClose,
  remote = false,
  onUsePage = () => undefined,
  onRelink = () => undefined,
  onContentBounds,
}: PublicationPanelViewProps): JSX.Element {
  const contentRef = useContentBounds(onContentBounds)
  const { status, network, account, steps, reason, evidence, request, relink } = publication
  const running = status === "running"
  return (
    <aside
      aria-label="Publicación en Meta"
      className="flex w-[560px] shrink-0 flex-col border-line-1 border-r bg-surface-sidebar"
      data-slot-name="publication-panel"
    >
      <div className="flex shrink-0 items-center gap-3 border-line-subtle border-b px-4 py-3">
        <NetworkTile network={network} size={24} glyph={14} radius={7} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span role="status" className="font-medium text-foreground text-sm">
            {TITLES[status]}
          </span>
          <span className="truncate text-(--ink-250) text-xs">
            {`${NETWORK_NAMES[network]} · ${account}`}
          </span>
        </div>
        {running && onFloat !== undefined ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Volver a la ventana flotante"
            title="Volver a la ventana flotante"
            onClick={onFloat}
          >
            <PictureInPicture2 aria-hidden="true" />
          </Button>
        ) : null}
        {running ? (
          <Button variant="destructive" size="sm" disabled={stopping} onClick={onStop}>
            {stopping ? "Deteniendo…" : "Detener"}
          </Button>
        ) : (
          <Button variant="outline" size="sm" onClick={onClose}>
            Cerrar
          </Button>
        )}
      </div>
      {running && request !== undefined ? (
        <PublicationRequestView
          key={`${request.need}:${request.pageName ?? ""}`}
          request={request}
          network={network}
          remote={remote}
          onUsePage={onUsePage}
        />
      ) : null}
      <div className="flex max-h-44 shrink-0 flex-col gap-2 overflow-y-auto border-line-subtle border-b px-4 py-3">
        {reason === undefined ? null : <p className="m-0 text-foreground text-sm">{reason}</p>}
        {relink === true && !remote ? (
          <Button size="sm" className="self-start" onClick={onRelink}>
            Vincular la página otra vez
          </Button>
        ) : null}
        {evidence === undefined ? null : <Evidence evidence={evidence} />}
        {error === undefined ? null : (
          <p role="alert" className="m-0 text-danger text-sm">
            {error}
          </p>
        )}
        <ol
          aria-label="Pasos"
          className="m-0 flex list-none flex-col gap-1 p-0 text-(--ink-200) text-xs"
        >
          {steps.toReversed().map(({ at, text }) => (
            <li key={`${at}:${text}`} className="flex gap-2">
              <time dateTime={at} className="shrink-0 font-mono text-(--ink-250)">
                {stepTime(at)}
              </time>
              <span className="min-w-0 break-words">{text}</span>
            </li>
          ))}
        </ol>
      </div>
      <div ref={contentRef} className="min-h-0 flex-1 bg-background" />
    </aside>
  )
}

export function LivePublication(): JSX.Element | null {
  const { shown, change, dismiss, place, setPlace } = usePublications()
  const { reportBounds } = useBrowser()
  const [stoppingId, setStoppingId] = useState<string>()
  const [error, setError] = useState<string>()
  if (shown === undefined) return null
  const { id, pieceId, revision, mode } = shown

  const stop = async (): Promise<void> => {
    setStoppingId(id)
    const failure = await change({ kind: "stop", id })
    setError(failure)
    if (failure !== undefined) setStoppingId(undefined)
  }

  const relink = async (): Promise<void> => {
    await window.aivora?.browser.close().catch(() => undefined)
    setError(await change({ kind: "start", pieceId, revision, mode, relink: true }))
  }

  const choosePage = async (name?: string): Promise<void> => {
    setError(await change({ kind: "use_page", id, ...(name === undefined ? {} : { name }) }))
  }

  const live = {
    publication: shown,
    stopping: stoppingId === id,
    error,
    onStop: () => void stop(),
    onUsePage: (name?: string) => void choosePage(name),
    ...(reportBounds === undefined ? {} : { onContentBounds: reportBounds }),
  }

  if (place === "hidden") {
    return <HiddenPublication publication={shown} onShow={() => setPlace("floating")} />
  }
  if (place === "floating") {
    return (
      <FloatingBrowser
        {...live}
        onOpenPanel={() => setPlace("panel")}
        onHide={() => setPlace("hidden")}
      />
    )
  }
  return (
    <PublicationPanelView
      {...live}
      onClose={dismiss}
      remote={isRemote()}
      onRelink={() => void relink()}
      {...(isRemote() ? {} : { onFloat: () => setPlace("floating") })}
    />
  )
}
