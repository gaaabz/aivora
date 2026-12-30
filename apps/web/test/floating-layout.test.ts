import { describe, expect, it } from "vitest"

import { pageCovered } from "../src/publications/floating-browser"
import {
  edgesOf,
  FLOATING_BAR,
  FLOATING_KEY,
  type FloatingGesture,
  floatingFrame,
  gestureStep,
  keyChoice,
  overlaps,
  readFloatingChoice,
  resizedChoice,
  saveFloatingChoice,
} from "../src/publications/floating-layout"

const SPACE = { container: { width: 1200, height: 700 } }
const COMPOSER = { left: 300, top: 560, right: 1000, bottom: 700 }
const CHAT = { ...SPACE, composer: COMPOSER }
const START = floatingFrame({ width: 320, position: { x: 400, y: 100 } }, SPACE, FLOATING_BAR)

function storage(initial?: string): Storage {
  let value = initial ?? null
  return {
    getItem: (key: string) => (key === FLOATING_KEY ? value : null),
    setItem: (_key: string, next: string) => {
      value = next
    },
  } as unknown as Storage
}

describe("the floating browser", () => {
  it("starts small at the top right, twelve pixels from the edges", () => {
    expect(floatingFrame({ width: 320 }, SPACE, FLOATING_BAR)).toEqual({
      x: 852,
      y: 12,
      width: 336,
      height: 256,
      page: { width: 320, height: 200 },
    })
  })

  it("is never smaller than its minimum nor outside the application", () => {
    const small = floatingFrame({ width: 10, position: { x: 5000, y: 5000 } }, SPACE, FLOATING_BAR)
    expect(small.page).toEqual({ width: 240, height: 150 })
    expect(edgesOf(small)).toMatchObject({ right: 1188, bottom: 688 })
  })

  it("never covers the message box, small or grown", () => {
    for (const grown of [false, true]) {
      const position = { x: 500, y: 650 }
      const frame = floatingFrame({ width: 600, position }, CHAT, 200, grown)
      expect(overlaps(edgesOf(frame), COMPOSER)).toBe(false)
    }
    const beside = floatingFrame({ width: 240, position: { x: 12, y: 650 } }, CHAT, FLOATING_BAR)
    expect(edgesOf(beside).bottom).toBe(688)
  })

  it("grows for the person and goes back to its size and place", () => {
    const choice = { width: 320, position: { x: 400, y: 100 } }
    const grown = floatingFrame(choice, SPACE, 150, true)
    expect(grown.page.width).toBeGreaterThan(800)
    expect(edgesOf(grown).right).toBeLessThanOrEqual(1188)
    expect(floatingFrame(choice, SPACE, FLOATING_BAR)).toEqual(START)
  })

  it("resizes with the shape of the page and leaves the opposite edges still", () => {
    const wider = resizedChoice(START, "e", { x: 80, y: 0 }, SPACE, FLOATING_BAR)
    expect(wider).toEqual({ width: 400, position: { x: 400, y: 100 } })
    const west = floatingFrame(
      resizedChoice(START, "nw", { x: -160, y: -100 }, SPACE, FLOATING_BAR),
      SPACE,
      FLOATING_BAR,
    )
    expect(west.page.width).toBeGreaterThan(320)
    expect(edgesOf(west)).toMatchObject({
      right: edgesOf(START).right,
      bottom: edgesOf(START).bottom,
    })
    const down = floatingFrame(
      resizedChoice(START, "s", { x: 0, y: 5000 }, CHAT, FLOATING_BAR),
      CHAT,
      FLOATING_BAR,
    )
    expect(edgesOf(down).bottom).toBeLessThanOrEqual(COMPOSER.top)
  })

  it("moves after a small slop and ends when the button is up", () => {
    const gesture: FloatingGesture = {
      pointerId: 1,
      from: { x: 10, y: 10 },
      frame: START,
      direction: null,
      moved: false,
    }
    const at = (clientX: number, buttons = 1, pointerId = 1) =>
      gestureStep(gesture, { pointerId, buttons, clientX, clientY: 10 }, SPACE, FLOATING_BAR)
    expect(at(14)).toBe("ignore")
    expect(at(60, 1, 2)).toBe("ignore")
    expect(at(60, 0)).toBe("end")
    expect(at(60)).toEqual({ width: 320, position: { x: 450, y: 100 } })
  })

  it("moves and resizes with the arrows", () => {
    const press = (key: string, resizing: boolean) =>
      keyChoice(START, key, resizing, SPACE, FLOATING_BAR)
    expect(press("ArrowLeft", false)).toEqual({ width: 320, position: { x: 388, y: 100 } })
    expect(press("ArrowRight", true)?.width).toBe(332)
    expect(press("ArrowUp", true)?.width).toBeLessThan(320)
    expect(press("Enter", false)).toBeUndefined()
  })

  it("remembers its place and size, and ignores what it cannot read", () => {
    const store = storage()
    const choice = { width: 480, position: { x: 30, y: 40 } }
    expect(readFloatingChoice(store)).toEqual({ width: 320 })
    saveFloatingChoice(store, choice)
    expect(readFloatingChoice(store)).toEqual(choice)
    for (const wrong of ["{", "null", "7", '{"width":"9"}']) {
      expect(readFloatingChoice(storage(wrong))).toEqual({ width: 320 })
    }
  })

  it("gives way to a dialog or a menu over the page, and only then", () => {
    const screen = { left: 0, top: 0, right: 1200, bottom: 700 }
    const far = { left: 0, top: 600, right: 100, bottom: 700 }
    expect(pageCovered(START, FLOATING_BAR, [far, screen])).toBe(true)
    expect(pageCovered(START, FLOATING_BAR, [far])).toBe(false)
    expect(pageCovered(START, FLOATING_BAR, [])).toBe(false)
  })
})
