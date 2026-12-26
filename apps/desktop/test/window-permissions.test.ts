import { describe, expect, it } from "vitest"
import { windowMay } from "../src/window-permissions.ts"

const OWN = "http://127.0.0.1:5173"

describe("main window permissions", () => {
  it("allows the microphone but never the camera", () => {
    expect(windowMay(OWN, "media", `${OWN}/`, ["audio"])).toBe(true)
    expect(windowMay(OWN, "media", `${OWN}/`, ["video"])).toBe(false)
    expect(windowMay(OWN, "media", `${OWN}/`, ["audio", "video"])).toBe(false)
    expect(windowMay(OWN, "media", `${OWN}/`)).toBe(false)
  })

  it("allows what the window already uses", () => {
    for (const permission of ["notifications", "clipboard-sanitized-write", "fullscreen"]) {
      expect(windowMay(OWN, permission, OWN)).toBe(true)
    }
  })

  it("denies the rest", () => {
    for (const permission of ["clipboard-read", "geolocation", "display-capture", "usb"]) {
      expect(windowMay(OWN, permission, OWN)).toBe(false)
    }
  })

  it("denies every other origin", () => {
    for (const url of ["https://example.com", "http://127.0.0.1:5174", "null", "", undefined]) {
      expect(windowMay(OWN, "media", url, ["audio"])).toBe(false)
      expect(windowMay(OWN, "notifications", url)).toBe(false)
    }
  })
})
