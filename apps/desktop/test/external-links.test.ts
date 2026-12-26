import { describe, expect, it } from "vitest"
import { externalUrl } from "../src/external-links.ts"

describe("the links that may leave the app", () => {
  it.each([
    ["https://example.com/a?b=1#c", "https://example.com/a?b=1#c"],
    ["http://example.com", "http://example.com/"],
    ["HTTPS://EXAMPLE.com/", "https://example.com/"],
  ])("lets %s through", (raw, expected) => {
    expect(externalUrl(raw)).toBe(expected)
  })

  it.each([
    "file:///C:/Windows/System32/calc.exe",
    "javascript:alert(1)",
    "data:text/html,hi",
    "mailto:a@example.com",
    "ms-settings:privacy",
    "blob:https://example.com/1",
    "\\\\server\\share",
    "about:blank",
    "/relative",
    "",
  ])("refuses %s", (raw) => {
    expect(externalUrl(raw)).toBeUndefined()
  })
})
