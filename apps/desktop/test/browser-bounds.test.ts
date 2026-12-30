import { describe, expect, it } from "vitest"
import { checkViewBounds, fitViewBounds, fixedPagePlace } from "../src/browser-bounds.ts"

const WINDOW = { width: 1280, height: 800 }

describe("checkViewBounds", () => {
  it("accepts a rectangle inside the window and null to hide", () => {
    expect(checkViewBounds({ x: 760, y: 44, width: 520, height: 756 }, WINDOW)).toEqual({
      ok: true,
      bounds: { x: 760, y: 44, width: 520, height: 756 },
    })
    expect(checkViewBounds({ x: 0, y: 0, width: 1280, height: 800 }, WINDOW).ok).toBe(true)
    expect(checkViewBounds(null, WINDOW)).toEqual({ ok: true, bounds: null })
  })

  it.each([
    ["undefined", undefined, "bounds must be an object or null"],
    ["a string", "760,44,520,756", "bounds must be an object or null"],
    ["an array", [760, 44, 520, 756], "bounds must be an object or null"],
    [
      "a missing field",
      { x: 0, y: 0, width: 10 },
      "bounds must have exactly x, y, width and height",
    ],
    [
      "an extra field",
      { x: 0, y: 0, width: 10, height: 10, z: 1 },
      "bounds must have exactly x, y, width and height",
    ],
    ["NaN", { x: Number.NaN, y: 0, width: 10, height: 10 }, "bounds.x must be a finite number"],
    [
      "Infinity",
      { x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 10 },
      "bounds.width must be a finite number",
    ],
    [
      "a numeric string",
      { x: 0, y: "4", width: 10, height: 10 },
      "bounds.y must be a finite number",
    ],
    [
      "a negative value",
      { x: 0, y: 0, width: 10, height: -1 },
      "bounds.height must not be negative",
    ],
    [
      "overflow on x",
      { x: 761, y: 44, width: 520, height: 756 },
      "bounds must lie within the window",
    ],
    [
      "overflow on y",
      { x: 760, y: 45, width: 520, height: 756 },
      "bounds must lie within the window",
    ],
  ])("refuses %s", (_name, value, message) => {
    expect(checkViewBounds(value, WINDOW)).toEqual({ ok: false, message })
  })
})

describe("fixedPagePlace", () => {
  it.each([
    [
      { x: 100, y: 60, width: 240, height: 150 },
      { x: 100, y: 60, width: 240, height: 150 },
      0.1875,
    ],
    [{ x: 100, y: 60, width: 320, height: 200 }, { x: 100, y: 60, width: 320, height: 200 }, 0.25],
    [{ x: 0, y: 44, width: 560, height: 700 }, { x: 0, y: 44, width: 560, height: 350 }, 0.4375],
    [{ x: 10, y: 0, width: 1000, height: 400 }, { x: 190, y: 0, width: 640, height: 400 }, 0.5],
  ])("fits the whole page in %o", (area, bounds, scale) => {
    expect(fixedPagePlace(area)).toEqual({ bounds, scale })
  })

  it("has no place without room", () => {
    expect(fixedPagePlace({ x: 0, y: 0, width: 0, height: 200 })).toBeUndefined()
  })
})

describe("fitViewBounds", () => {
  it("keeps bounds that fit and rounds them", () => {
    expect(fitViewBounds({ x: 759.6, y: 44.2, width: 520.4, height: 755.8 }, WINDOW)).toEqual({
      x: 760,
      y: 44,
      width: 520,
      height: 756,
    })
  })

  it("clips bounds to a window that shrank since they were reported", () => {
    expect(
      fitViewBounds({ x: 760, y: 44, width: 520, height: 756 }, { width: 1000, height: 600 }),
    ).toEqual({ x: 760, y: 44, width: 240, height: 556 })
    expect(
      fitViewBounds({ x: 760, y: 44, width: 520, height: 756 }, { width: 500, height: 40 }),
    ).toEqual({ x: 500, y: 40, width: 0, height: 0 })
  })
})
