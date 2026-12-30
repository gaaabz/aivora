import { describe, expect, it } from "vitest"

import { isSecurityText, parseMetaAddress, parseMetaPage, plannerUrl } from "../src/index.ts"

const PAGE = { pageId: "100000000000001", businessId: "200000000000002", name: "Café Andino" }

describe("the page of Meta", () => {
  it("takes only digits of a bounded length", () => {
    expect(parseMetaAddress({ ...PAGE, token: "x" })).toEqual({
      pageId: PAGE.pageId,
      businessId: PAGE.businessId,
    })
    for (const pageId of ["", "1a", "1&x=2", "1".repeat(21), 1, null]) {
      expect(parseMetaAddress({ pageId })).toBeUndefined()
      expect(parseMetaPage({ ...PAGE, pageId })).toBeUndefined()
    }
    expect(parseMetaPage({ ...PAGE, businessId: "x" })).toEqual({
      pageId: PAGE.pageId,
      name: PAGE.name,
    })
    expect(parseMetaPage(undefined)).toBeUndefined()
  })

  it("has a planner with its identifiers", () => {
    const planner = "https://business.facebook.com/latest/content_calendar"
    expect(plannerUrl()).toBe(planner)
    expect(plannerUrl({ pageId: "1", name: "x" })).toBe(`${planner}?asset_id=1`)
    expect(plannerUrl(PAGE)).toBe(
      `${planner}?business_id=${PAGE.businessId}&asset_id=${PAGE.pageId}`,
    )
  })

  it("recognizes a security check", () => {
    expect(isSecurityText("Completa la  verificación de seguridad")).toBe(true)
    expect(isSecurityText("Crear publicación")).toBe(false)
  })
})
