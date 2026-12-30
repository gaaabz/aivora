import type { BrowserViewBounds, Publication } from "@aivora/contracts"
import { EyeOff, GripVertical, PanelLeft, Square } from "lucide-react"
import {
  type JSX,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

import { contentBoundsOf } from "@/chat/browser-panel"
import { browserStorage } from "@/chat/model-picker"
import { NETWORK_NAMES, NetworkTile } from "@/chat/network-tile"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import {
  type Edges,
  edgesOf,
  FLOATING_BAR,
  FLOATING_INSET,
  type FloatingChoice,
  type FloatingFrame,
  type FloatingGesture,
  type FloatingSpace,
  floatingFrame,
  gestureStep,
  keyChoice,
  overlaps,
  RESIZE_DIRECTIONS,
  type ResizeDirection,
  readFloatingChoice,
  saveFloatingChoice,
} from "./floating-layout"
import { PublicationRequestView } from "./publication-request"

const LAYERS = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-slot$="-overlay"]',
  "[data-radix-popper-content-wrapper]",
  '[data-slot-name="composer-menu"]',
  '[data-slot-name="conversation-notices"] > *',
].join(",")
const COMPOSER = '[data-slot-name="composer"]'
const MEASURE_MS = 200

const HANDLES: Readonly<Record<ResizeDirection, string>> = {
  n: "inset-x-0 -top-1 h-2 cursor-ns-resize",
  s: "inset-x-0 -bottom-1 h-2 cursor-ns-resize",
  w: "inset-y-0 -left-1 w-2 cursor-ew-resize",
  e: "inset-y-0 -right-1 w-2 cursor-ew-resize",
  nw: "-left-2 -top-2 size-4 cursor-nwse-resize",
  ne: "-right-2 -top-2 size-4 cursor-nesw-resize",
  sw: "-bottom-2 -left-2 size-4 cursor-nesw-resize",
  se: "-bottom-2 -right-2 size-4 cursor-nwse-resize",
}

const MOVE_LABEL =
  "Mover la ventana del navegador. Las flechas la mueven y Mayús con las flechas cambia su tamaño."

interface Scene extends FloatingSpace {
  readonly request: number
  readonly layers: readonly Edges[]
}

export function pageCovered(
  frame: FloatingFrame,
  chrome: number,
  layers: readonly Edges[],
): boolean {
  const page = edgesOf({ x: frame.x + FLOATING_INSET, y: frame.y + chrome, ...frame.page })
  return layers.some((layer) => overlaps(page, layer))
}

function measureScene(root: HTMLElement, request: HTMLElement | null): Scene {
  const origin = root.getBoundingClientRect()
  const within = (element: Element): Edges => {
    const { left, top, right, bottom } = element.getBoundingClientRect()
    return {
      left: left - origin.left,
      top: top - origin.top,
      right: right - origin.left,
      bottom: bottom - origin.top,
    }
  }
  const seen = ({ left, top, right, bottom }: Edges): boolean => right > left && bottom > top
  const composer = document.querySelector(COMPOSER)
  const message = composer === null ? undefined : within(composer)
  return {
    container: { width: origin.width, height: origin.height },
    composer: message !== undefined && seen(message) ? message : undefined,
    request: request?.offsetHeight ?? 0,
    layers: [...document.querySelectorAll(LAYERS)]
      .filter((element) => !root.contains(element))
      .map(within)
      .filter(seen),
  }
}

function useScene(
  root: RefObject<HTMLElement | null>,
  request: RefObject<HTMLElement | null>,
): Scene | undefined {
  const [scene, setScene] = useState<Scene>()
  useLayoutEffect(() => {
    const element = root.current
    if (element === null) return
    let last = ""
    const measure = (): void => {
      const next = measureScene(element, request.current)
      const text = JSON.stringify(next)
      if (text === last) return
      last = text
      setScene(next)
    }
    measure()
    let next = 0
    const portals = new MutationObserver(() => {
      measure()
      cancelAnimationFrame(next)
      next = requestAnimationFrame(measure)
    })
    portals.observe(document.body, { childList: true })
    const resized = new ResizeObserver(measure)
    resized.observe(element)
    if (request.current !== null) resized.observe(request.current)
    const timer = setInterval(measure, MEASURE_MS)
    return () => {
      portals.disconnect()
      cancelAnimationFrame(next)
      resized.disconnect()
      clearInterval(timer)
    }
  }, [root, request])
  return scene
}

export interface FloatingBrowserViewProps {
  readonly publication: Publication
  readonly stopping: boolean
  readonly error?: string | undefined
  readonly onStop: () => void
  readonly onUsePage: (name?: string) => void
  readonly onOpenPanel: () => void
  readonly onHide: () => void
}

function BarButton({
  label,
  disabled = false,
  onClick,
  children,
}: {
  readonly label: string
  readonly disabled?: boolean
  readonly onClick: () => void
  readonly children: JSX.Element
}): JSX.Element {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      title={label}
      disabled={disabled}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}

export function FloatingBar({
  publication,
  stopping,
  onStop,
  onOpenPanel,
  onHide,
  onMoveKey,
}: Omit<FloatingBrowserViewProps, "error" | "onUsePage"> & {
  readonly onMoveKey?: ((event: KeyboardEvent<HTMLButtonElement>) => void) | undefined
}): JSX.Element {
  const { network, account, steps } = publication
  const name = `${NETWORK_NAMES[network]} · ${account}`
  const step = steps.at(-1)?.text ?? "Empezando…"
  return (
    <div className="flex items-center gap-1.5 px-2" style={{ height: FLOATING_BAR }}>
      {onMoveKey === undefined ? null : (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={MOVE_LABEL}
          title="Mover"
          className="-mr-1 w-4 cursor-grab"
          onKeyDown={onMoveKey}
        >
          <GripVertical aria-hidden="true" />
        </Button>
      )}
      <NetworkTile network={network} size={20} glyph={12} radius={6} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium text-foreground text-xs" title={name}>
          {name}
        </span>
        <span role="status" className="truncate text-(--ink-250) text-xs" title={step}>
          {stopping ? "Deteniendo…" : step}
        </span>
      </div>
      <BarButton label="Abrir en el panel" onClick={onOpenPanel}>
        <PanelLeft aria-hidden="true" />
      </BarButton>
      <BarButton label="Detener la publicación" disabled={stopping} onClick={onStop}>
        <Square aria-hidden="true" className="fill-current text-danger" />
      </BarButton>
      <BarButton label="Ocultar el navegador" onClick={onHide}>
        <EyeOff aria-hidden="true" />
      </BarButton>
    </div>
  )
}

export function FloatingBrowser({
  onContentBounds,
  error,
  onUsePage,
  ...bar
}: FloatingBrowserViewProps & {
  readonly onContentBounds?: (bounds: BrowserViewBounds | null) => void
}): JSX.Element {
  const { network, request } = bar.publication
  const root = useRef<HTMLDivElement>(null)
  const asked = useRef<HTMLDivElement>(null)
  const page = useRef<HTMLDivElement>(null)
  const gesture = useRef<FloatingGesture | null>(null)
  const [choice, setChoice] = useState(() => readFloatingChoice(browserStorage()))
  const latest = useRef(choice)
  const scene = useScene(root, asked)
  const grown = request !== undefined
  const chrome = FLOATING_BAR + (scene?.request ?? 0)
  const frame = scene === undefined ? undefined : floatingFrame(choice, scene, chrome, grown)
  const covered =
    scene === undefined || frame === undefined || pageCovered(frame, chrome, scene.layers)
  const { x, y, width, height } = frame ?? { x: 0, y: 0, width: 0, height: 0 }

  // biome-ignore lint/correctness/useExhaustiveDependencies: the place of the window moves the page inside it
  useEffect(() => {
    const element = page.current
    if (onContentBounds === undefined || element === null) return
    const report = (): void => {
      const { innerWidth, innerHeight } = window
      const viewport = { width: innerWidth, height: innerHeight }
      onContentBounds(covered ? null : contentBoundsOf(element.getBoundingClientRect(), viewport))
    }
    report()
    window.addEventListener("resize", report)
    return () => window.removeEventListener("resize", report)
  }, [onContentBounds, covered, x, y, width, height, chrome])

  useEffect(() => () => onContentBounds?.(null), [onContentBounds])

  const change = (next: FloatingChoice): void => {
    if (scene === undefined) return
    const { x, y, page } = floatingFrame(next, scene, chrome)
    latest.current = { width: page.width, position: { x, y } }
    setChoice(latest.current)
  }
  const finish = useCallback((): void => {
    if (gesture.current?.moved === true) saveFloatingChoice(browserStorage(), latest.current)
    gesture.current = null
  }, [])

  useEffect(() => {
    window.addEventListener("blur", finish)
    return () => window.removeEventListener("blur", finish)
  }, [finish])

  const begin = (event: PointerEvent<HTMLElement>, direction: ResizeDirection | null): void => {
    if (event.button !== 0 || frame === undefined || grown) return
    gesture.current = {
      pointerId: event.pointerId,
      from: { x: event.clientX, y: event.clientY },
      frame,
      direction,
      moved: false,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const follow = {
    onPointerMove: (event: PointerEvent<HTMLElement>): void => {
      const current = gesture.current
      if (current === null || scene === undefined) return
      const step = gestureStep(current, event, scene, chrome)
      if (step === "end") finish()
      if (typeof step === "string") return
      gesture.current = { ...current, moved: true }
      change(step)
    },
    onPointerUp: finish,
    onPointerCancel: finish,
    onLostPointerCapture: finish,
  }
  const onMoveKey = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (scene === undefined || frame === undefined) return
    const next = keyChoice(frame, event.key, event.shiftKey, scene, chrome)
    if (next === undefined) return
    event.preventDefault()
    change(next)
    saveFloatingChoice(browserStorage(), latest.current)
  }

  return (
    <div
      ref={root}
      className="pointer-events-none absolute inset-x-0 top-(--layout-header) bottom-0 z-40"
    >
      <section
        aria-label="Navegador de la publicación"
        data-slot-name="floating-browser"
        className={cn(
          "pointer-events-auto absolute select-none rounded-xl bg-surface-sidebar shadow-2xl/35 ring-1 ring-line-2 ring-inset",
          frame === undefined && "invisible",
        )}
        style={{ left: x, top: y, width, height }}
      >
        <div
          className={cn("touch-none", !grown && "cursor-grab active:cursor-grabbing")}
          onPointerDown={(event) => begin(event, null)}
          {...follow}
        >
          <FloatingBar {...bar} onMoveKey={grown ? undefined : onMoveKey} />
        </div>
        <div ref={asked} className="select-text">
          {request === undefined ? null : (
            <PublicationRequestView
              key={`${request.need}:${request.pageName ?? ""}`}
              request={request}
              network={network}
              remote={false}
              onUsePage={onUsePage}
            />
          )}
          {error === undefined ? null : (
            <p role="alert" className="m-0 px-4 py-2 text-danger text-xs">
              {error}
            </p>
          )}
        </div>
        <div
          ref={page}
          className="flex items-center justify-center bg-background text-(--ink-250) text-xs"
          style={{ marginInline: FLOATING_INSET, height: frame?.page.height }}
        >
          El navegador vuelve enseguida
        </div>
        {grown
          ? null
          : RESIZE_DIRECTIONS.map((direction) => (
              <div
                key={direction}
                role="presentation"
                className={cn("absolute touch-none", HANDLES[direction])}
                onPointerDown={(event) => begin(event, direction)}
                {...follow}
              />
            ))}
      </section>
    </div>
  )
}

export function HiddenPublication({
  publication: { network, account, request },
  onShow,
}: {
  readonly publication: Publication
  readonly onShow: () => void
}): JSX.Element {
  return (
    <Button
      variant="outline"
      size="sm"
      className="absolute top-[calc(var(--layout-header)+12px)] right-3 z-40 rounded-full bg-surface-sidebar shadow-lg dark:bg-surface-sidebar"
      data-slot-name="hidden-publication"
      aria-label={`Mostrar el navegador de la publicación en ${NETWORK_NAMES[network]}, ${account}`}
      onClick={onShow}
    >
      <NetworkTile network={network} size={16} glyph={10} radius={5} />
      {request === undefined ? "Publicando en Meta…" : "Meta te necesita"}
      <span className="text-(--ink-250)">Mostrar</span>
    </Button>
  )
}
