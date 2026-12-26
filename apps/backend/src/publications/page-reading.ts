import type { BrowserSnapshotNode, PublicationMode, UntrustedPageSnapshot } from "@aivora/contracts"

const FIELD_ROLES: readonly string[] = ["combobox", "searchbox", "spinbutton", "textbox"]
const RISKY_LABEL =
  /\b(publicar|publica|publish|programar|programa|schedule|compartir|comparte|share|enviar|submit)\b|^post$/
const SCHEDULE_LABEL = /\b(programar|programa|schedule)\b/
const FORBIDDEN_LABEL =
  /^(promocionar|crear anuncio|boost|create ad|eliminar|borrar|delete|pagar|pay)\b/
const SECURITY_NOTICE =
  /captcha|no soy un robot|not a robot|(control|comprobacion|verificacion) de seguridad|security check|confirma(r)? (tu|que|la) (identidad|eres|cuenta)|confirm (your identity|it.s you)|verify your (identity|account)|verifica(r)? tu (identidad|cuenta)|two-factor|en dos pasos|codigo de (verificacion|seguridad|inicio)|(security|verification|login) code|unusual (activity|login)|actividad (inusual|sospechosa)|automated behavio|comportamiento automatizado|temporarily (blocked|restricted)|bloque(o|ado|ada) temporal/
const FAILED_TEXT =
  /\b(error|fallo|failed|no se pudo|no se ha podido|no pudimos|couldn.t|could not|wasn.t|not published|no se public|problema|problem|intentalo|try again|salio mal|went wrong)\b/
const PENDING_TEXT =
  /\b(procesando|processing|publicando|publishing|subiendo|uploading|programando|scheduling|cargando|loading|se publicara en breve)\b/
const SCHEDULED_TEXT = /\b(programad[ao]|programo|scheduled(?! (posts|content)))\b/
const PUBLISHED_TEXT =
  /\b(publicad[ao]|publico|published(?! (posts|content))|posted|compartid[ao]|compartio|shared|is live)\b/

export function normalized(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
}

function accountKey(name: string): string {
  return normalized(name).replace(/^@/, "")
}

export function sameAccount(left: string, right: string): boolean {
  return accountKey(left) !== "" && accountKey(left) === accountKey(right)
}

export function pageNames(page: UntrustedPageSnapshot, account: string): boolean {
  return page.nodes.some(({ name, value = "" }) =>
    [name, value].some((text) => sameAccount(text, account)),
  )
}

export function isField({ role }: BrowserSnapshotNode): boolean {
  return FIELD_ROLES.includes(role)
}

export function isRisky(node: BrowserSnapshotNode, contentReady: boolean): boolean {
  if (isField(node)) return false
  const label = normalized(node.name)
  return RISKY_LABEL.test(label) || (contentReady && label === "")
}

export function isForbidden({ name }: BrowserSnapshotNode): boolean {
  return FORBIDDEN_LABEL.test(normalized(name))
}

export function labelMode({ name }: BrowserSnapshotNode): PublicationMode | undefined {
  const label = normalized(name)
  if (label === "") return undefined
  return SCHEDULE_LABEL.test(label) ? "schedule" : "now"
}

function lines(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "")
    .join("\n")
}

export function sameText(left: string, right: string): boolean {
  return lines(left) === lines(right)
}

export function hasSecurityNotice(page: UntrustedPageSnapshot, caption: string): boolean {
  const own = normalized(caption)
  return page.nodes.some((node) => {
    const text = normalized(node.name)
    return (
      node.role !== "link" && !isField(node) && !own.includes(text) && SECURITY_NOTICE.test(text)
    )
  })
}

export function confirmationProblem(said: string, mode: PublicationMode): string | undefined {
  if (FAILED_TEXT.test(said)) return "that text speaks of a problem, not of a finished publication"
  if (PENDING_TEXT.test(said)) return "that text says Meta is still working: wait and look again"
  const scheduled = SCHEDULED_TEXT.test(said)
  if (mode === "schedule" && !scheduled) return "that text does not say the post is scheduled"
  return mode === "now" && (scheduled || !PUBLISHED_TEXT.test(said))
    ? "that text does not say the post is published"
    : undefined
}

export function renderPage(page: UntrustedPageSnapshot): string {
  const body = page.nodes.map(({ role, name, ref, value, url, states }) =>
    [
      `> ${role}`,
      ...(ref === undefined ? [] : [`[${ref}]`]),
      JSON.stringify(name),
      ...(value === undefined ? [] : [`value=${JSON.stringify(value)}`]),
      ...(url === undefined ? [] : [`url=${JSON.stringify(url)}`]),
      ...(states === undefined ? [] : [`(${states.join(", ")})`]),
    ].join(" "),
  )
  return [
    page.label,
    `Page: ${page.url}`,
    ...body,
    ...(page.truncated ? ["The page is longer than this: the rest was cut."] : []),
  ].join("\n")
}
