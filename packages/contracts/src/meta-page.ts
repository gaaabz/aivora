import { CLIENT_LIMITS } from "./client.ts"

export const META_BUSINESS_ORIGIN = "https://business.facebook.com"

const PLANNER_URL = `${META_BUSINESS_ORIGIN}/latest/content_calendar`
const IDENTIFIER = /^\d{1,20}$/
const SECURITY_TEXT =
  /captcha|no soy un robot|not a robot|(control|comprobacion|verificacion) de seguridad|security check|confirma(r)? (tu|que|la) (identidad|eres|cuenta)|confirm (your identity|it.s you)|verify your (identity|account)|verifica(r)? tu (identidad|cuenta)|two-factor|en dos pasos|codigo de (verificacion|seguridad|inicio)|(security|verification|login) code|unusual (activity|login)|actividad (inusual|sospechosa)|automated behavio|comportamiento automatizado|temporarily (blocked|restricted)|bloque(o|ado|ada) temporal/

export interface MetaAddress {
  readonly pageId?: string
  readonly businessId?: string
}

export interface MetaPage extends MetaAddress {
  readonly pageId: string
  readonly name: string
}

function identifierOf(value: unknown): string | undefined {
  return typeof value === "string" && IDENTIFIER.test(value) ? value : undefined
}

export function parseMetaAddress(input: unknown): MetaAddress | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const fields = input as Record<string, unknown>
  const pageId = identifierOf(fields.pageId)
  const businessId = identifierOf(fields.businessId)
  if (pageId === undefined && businessId === undefined) return undefined
  return {
    ...(pageId === undefined ? {} : { pageId }),
    ...(businessId === undefined ? {} : { businessId }),
  }
}

export function parsePageName(input: unknown): string | undefined {
  const name = typeof input === "string" ? input.replace(/\s+/g, " ").trim() : ""
  return name === "" || name.length > CLIENT_LIMITS.accountLength ? undefined : name
}

export function parseMetaPage(input: unknown): MetaPage | undefined {
  const { pageId, ...rest } = parseMetaAddress(input) ?? {}
  const name = parsePageName((input as { readonly name?: unknown } | null | undefined)?.name)
  return pageId === undefined || name === undefined ? undefined : { ...rest, pageId, name }
}

export function plannerUrl(page?: MetaPage): string {
  if (page === undefined) return PLANNER_URL
  const business = page.businessId === undefined ? "" : `business_id=${page.businessId}&`
  return `${PLANNER_URL}?${business}asset_id=${page.pageId}`
}

export function isSecurityText(text: string): boolean {
  const plain = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  return SECURITY_TEXT.test(plain.replace(/\s+/g, " "))
}
