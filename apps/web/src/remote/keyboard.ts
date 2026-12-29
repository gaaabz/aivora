const KEYBOARD_PX = 150

export interface VisibleArea {
  readonly height: number
  readonly top: number
  readonly keyboard: boolean
}

export function visibleArea(
  windowHeight: number,
  { height, offsetTop, scale }: Pick<VisualViewport, "height" | "offsetTop" | "scale">,
): VisibleArea | undefined {
  if (Math.abs(scale - 1) > 0.01) return undefined
  return { height, top: Math.max(0, offsetTop), keyboard: windowHeight - height > KEYBOARD_PX }
}

export function followKeyboard(): void {
  const viewport = window.visualViewport
  if (viewport === null) return
  const root = document.documentElement
  const update = (): void => {
    const area = visibleArea(window.innerHeight, viewport)
    if (area === undefined) return
    root.style.setProperty("--app-height", `${area.height}px`)
    root.style.setProperty("--app-top", `${area.top}px`)
    root.toggleAttribute("data-keyboard", area.keyboard)
  }
  update()
  viewport.addEventListener("resize", update)
  viewport.addEventListener("scroll", update)
}
