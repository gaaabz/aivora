import { describe, expect, it } from "vitest"
import { guardWindowPermissions, windowMay } from "../src/window-permissions.ts"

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

  it("asks macOS only for the microphone of its own page", async () => {
    let asked = 0
    const answer = (allowed: Promise<boolean>, permission: string, url: string, media: string) =>
      new Promise<boolean>((done) => {
        guardWindowPermissions(
          {
            setPermissionCheckHandler: () => undefined,
            setPermissionRequestHandler: (handler) =>
              handler?.({} as never, permission as never, done, {
                requestingUrl: url,
                mediaTypes: [media],
              } as never),
          },
          OWN,
          () => {
            asked += 1
            return allowed
          },
        )
      })
    const yes = Promise.resolve(true)
    expect(await answer(yes, "media", OWN, "video")).toBe(false)
    expect(await answer(yes, "media", "https://example.com", "audio")).toBe(false)
    expect(await answer(yes, "notifications", OWN, "audio")).toBe(true)
    expect(asked).toBe(0)
    expect(await answer(yes, "media", OWN, "audio")).toBe(true)
    expect(await answer(Promise.resolve(false), "media", OWN, "audio")).toBe(false)
    expect(await answer(Promise.reject(new Error("x")), "media", OWN, "audio")).toBe(false)
    expect(asked).toBe(3)
  })

  it("denies every other origin", () => {
    for (const url of ["https://example.com", "http://127.0.0.1:5174", "null", "", undefined]) {
      expect(windowMay(OWN, "media", url, ["audio"])).toBe(false)
      expect(windowMay(OWN, "notifications", url)).toBe(false)
    }
  })
})
