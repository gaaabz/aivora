import type { BrowserViewBounds } from "@aivora/contracts"
import { ExternalLink, RotateCcw, X } from "lucide-react"
import { type FormEvent, type JSX, type ReactNode, type RefObject, useEffect, useRef } from "react"

import { Button } from "@/components/ui/button"
import { InputGroup, InputGroupInput } from "@/components/ui/input-group"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { useBrowser } from "@/layout/browser-context"
import { BrandCaptureBar, BrandCaptureChoice, useBrandCapture } from "./brand-capture"
import { LiveAccessOffer } from "./browser-access-offer"
import { LiveAgentUse } from "./browser-request"
import type { BrowserPanel as BrowserPanelModel } from "./browser-toggle"

export const BROWSER_PANEL = {
  placeholder: "Escribe una URL…",
  empty:
    "Escribe una dirección arriba para navegar sin salir de Aivora. Algunos sitios bloquean su vista embebida.",
  reload: "Recargar",
  external: "Abrir en pestaña nueva",
  close: "Cerrar",
  blocked: "Aivora no abrió estos sitios porque no están autorizados:",
}

export interface BrowserPanelViewProps {
  readonly draft: string
  readonly url: string
  readonly reloads: number
  readonly embedded: boolean
  readonly message: string | null
  readonly blocked?: readonly string[]
  readonly bar?: ReactNode
  readonly cover?: ReactNode
  readonly onDraftChange: (draft: string) => void
  readonly onGo: () => void
  readonly onReload: () => void
  readonly onExternal: () => void
  readonly onClose: () => void
  readonly onContentBounds?: (bounds: BrowserViewBounds | null) => void
}

export interface ContentRect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

export function contentBoundsOf(
  rect: ContentRect,
  viewport: { readonly width: number; readonly height: number },
): BrowserViewBounds {
  const x = Math.min(Math.max(0, Math.round(rect.left)), Math.floor(viewport.width))
  const y = Math.min(Math.max(0, Math.round(rect.top)), Math.floor(viewport.height))
  const right = Math.min(Math.round(rect.right), Math.floor(viewport.width))
  const bottom = Math.min(Math.round(rect.bottom), Math.floor(viewport.height))
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) }
}

export function useContentBounds(
  onContentBounds: ((bounds: BrowserViewBounds | null) => void) | undefined,
): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = ref.current
    if (onContentBounds === undefined || element === null) return
    const report = (): void => {
      onContentBounds(
        contentBoundsOf(element.getBoundingClientRect(), {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      )
    }
    report()
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(report)
    observer?.observe(element)
    window.addEventListener("resize", report)
    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", report)
      onContentBounds(null)
    }
  }, [onContentBounds])
  return ref
}

const ACTION_CLASS =
  "size-8 shrink-0 rounded-[7px] text-(--ink-200) hover:bg-surface-hover hover:text-foreground"

export function submitHandler(onGo: () => void): (event: FormEvent<HTMLFormElement>) => void {
  return (event) => {
    event.preventDefault()
    onGo()
  }
}

function Action({
  label,
  onClick,
  children,
}: {
  readonly label: string
  readonly onClick: () => void
  readonly children: JSX.Element
}): JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={label}
          className={ACTION_CLASS}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

function PageArea({
  url,
  reloads,
  embedded,
  onContentBounds,
}: Pick<BrowserPanelViewProps, "url" | "reloads" | "embedded" | "onContentBounds">): JSX.Element {
  const contentRef = useContentBounds(onContentBounds)
  return (
    <div ref={contentRef} className="relative min-h-0 flex-1 bg-background">
      <div className="absolute inset-0 flex items-center justify-center px-8 text-center text-(--ink-250)">
        {BROWSER_PANEL.empty}
      </div>
      {embedded && url !== "" ? (
        <iframe
          key={`${url}${reloads}`}
          src={url}
          title={url}
          className="absolute inset-0 size-full border-0 bg-white"
        />
      ) : null}
    </div>
  )
}

export function BrowserPanelView({
  draft,
  url,
  reloads,
  embedded,
  message,
  blocked = [],
  bar,
  cover,
  onDraftChange,
  onGo,
  onReload,
  onExternal,
  onClose,
  onContentBounds,
}: BrowserPanelViewProps): JSX.Element {
  const bounds = onContentBounds === undefined ? {} : { onContentBounds }
  return (
    <TooltipProvider>
      <aside
        className="flex w-130 shrink-0 flex-col border-l border-line-1 bg-surface-sidebar"
        data-side-panel
        data-slot-name="browser-panel"
      >
        <div
          className="flex shrink-0 items-center gap-1 border-b border-line-subtle pr-3 pl-2"
          style={{ height: "var(--layout-header)" }}
        >
          <Action label={BROWSER_PANEL.reload} onClick={onReload}>
            <RotateCcw strokeWidth={2} aria-hidden="true" className="size-4" />
          </Action>
          <form className="mx-1 min-w-0 flex-1" onSubmit={submitHandler(onGo)}>
            <InputGroup className="h-9 rounded-lg border-line-2 bg-surface-input">
              <InputGroupInput
                value={draft}
                placeholder={BROWSER_PANEL.placeholder}
                aria-label={BROWSER_PANEL.placeholder}
                spellCheck={false}
                className="h-full px-3"
                onChange={(event) => onDraftChange(event.target.value)}
              />
            </InputGroup>
          </form>
          <Action label={BROWSER_PANEL.external} onClick={onExternal}>
            <ExternalLink strokeWidth={2} aria-hidden="true" className="size-4" />
          </Action>
          <Action label={BROWSER_PANEL.close} onClick={onClose}>
            <X strokeWidth={2} aria-hidden="true" className="size-4" />
          </Action>
        </div>
        {message === null && blocked.length === 0 ? null : (
          <div
            role="alert"
            className="flex max-h-32 shrink-0 flex-col gap-1 overflow-y-auto border-b border-line-subtle bg-surface-card px-4 py-2 text-xs text-(--ink-200)"
          >
            {message === null ? null : <p>{message}</p>}
            {blocked.length === 0 ? null : (
              <p>
                {BROWSER_PANEL.blocked} <span className="font-mono">{blocked.join(", ")}</span>
              </p>
            )}
          </div>
        )}
        {bar}
        {cover ?? <PageArea url={url} reloads={reloads} embedded={embedded} {...bounds} />}
      </aside>
    </TooltipProvider>
  )
}

type PanelSlots = Pick<BrowserPanelViewProps, "bar" | "cover">

function LivePanel({
  browser,
  ...slots
}: PanelSlots & { readonly browser: BrowserPanelModel }): JSX.Element {
  const { state } = browser
  return (
    <BrowserPanelView
      {...slots}
      draft={state.draft}
      url={state.url}
      reloads={state.reloads}
      embedded={browser.embedded}
      message={state.message}
      blocked={state.blocked}
      onDraftChange={browser.setDraft}
      onGo={browser.go}
      onReload={browser.reload}
      onExternal={browser.external}
      onClose={browser.close}
      {...(browser.embedded || browser.reportBounds === undefined
        ? {}
        : { onContentBounds: browser.reportBounds })}
    />
  )
}

function ClientPanel({
  browser,
  clientId,
}: {
  readonly browser: BrowserPanelModel
  readonly clientId: string
}): JSX.Element {
  const capture = useBrandCapture(clientId)
  const { choice, busy, result, onPick } = capture
  const shown = browser.network != null || choice !== null || result !== null
  return (
    <LivePanel
      browser={browser}
      bar={
        <>
          {browser.agent == null ? null : <LiveAgentUse threadId={browser.agent.threadId} />}
          <LiveAccessOffer offer={browser.access ?? null} onAnswer={browser.answerAccess} />
          {shown ? <BrandCaptureBar {...capture} /> : null}
        </>
      }
      cover={
        choice === null ? null : <BrandCaptureChoice choice={choice} busy={busy} onPick={onPick} />
      }
    />
  )
}

export function BrowserPanel(): JSX.Element | null {
  const browser = useBrowser()
  const { clientId } = browser
  if (!browser.state.open) return null
  return clientId === undefined ? (
    <LivePanel browser={browser} />
  ) : (
    <ClientPanel key={clientId} browser={browser} clientId={clientId} />
  )
}
