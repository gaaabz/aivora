import type {
  BrowserPageDialog,
  BrowserSnapshotNode,
  PublicationMode,
  UntrustedPageSnapshot,
} from "@aivora/contracts"

const FIELD_ROLES: readonly string[] = ["combobox", "searchbox", "spinbutton", "textbox"]
const RISKY_LABEL =
  /\b(publicar|publica|publish|programar|programa|schedule|compartir|comparte|share|enviar|submit)\b|^post$/
const SCHEDULE_LABEL = /\b(programar|programa|schedule)\b/
const FORBIDDEN_LABEL =
  /^(promocionar|crear anuncio|boost|create ad|eliminar|borrar|delete|pagar|pay)\b/
const CLOSING_LABEL =
  /^((cerrar|close)( (el |la |este |this )?(dialogo|cuadro de dialogo|ventana|aviso|mensaje|dialog|window|popup|banner|notice))?|x|×|(ahora|por ahora) no|no,? por ahora|not now|omitir|saltar|skip|(quizas? )?mas tarde|(maybe )?later|recordar(me|melo) mas tarde|remind me later|en otro momento|no,? gracias|no,? thanks|cancelar|cancel|seguir editando|keep editing|rechazar( las)? cookies( opcionales)?|decline optional cookies)$/
const CANCEL_LABEL = /^cancel(ar)?$/
const ACCEPTING_LABEL =
  /\b(acepto|aceptar|aceptas|accept|agree|de acuerdo|permitir|permite|allow|autorizar|authorize|activar|activa|turn on|enable|probar|prueba|try|empezar|comenzar|get started|suscribir\w*|subscribe|comprar|buy|obtener|get|canjear|claim|redeem|conectar|conecta|connect|vincular|vincula|link|upgrade|promocionar|promociona|boost|anuncio|advertise)\b/
const ELSEWHERE_LABEL =
  /\b(publicar|publica|compartir|comparte|post|publish|share)\b.*\b(tambien|also|as well)\b|\b(tambien|also)\b.*\b(publicar|publica|compartir|comparte|post|publish|share|en|on|to)\b/
const JOB_TITLE =
  /^((crear|nueva|editar) (publicacion|reel|foto|video)|(create|new|edit) (a )?(new )?(post|reel|photo|video)|(programar|schedule)( (la |tu |your )?(publicacion|reel|post))?|(configuracion|opciones|ajustes) de( la)? publicacion|post (settings|options)|(agregar|anadir|subir|seleccionar|add|upload|select) (fotos?|videos?|archivos?|photos?|files?|media)( (o|y|or|and|\/) (fotos?|videos?|photos?))?)$/
const CALENDAR_TITLE =
  /^((elegir|elige|seleccionar|selecciona|escoger|escoge|cambiar|editar|choose|select|pick|set|change|edit) ((la|una|el|un|tu|a|the|your) )?)?(fecha|hora|dia|date|time|day)( (y|and|&) ((la|una|the|a) )?(hora|time))?( (de|para|for|of) ((la|tu|the|your) )?(publicacion|programacion|post|reel))?$|^(calendario|calendar|(date|time) picker)$/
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

export interface OpenDialog {
  readonly id: number
  readonly title: string
  readonly modal: boolean
  readonly nodes: readonly BrowserSnapshotNode[]
}

export function openDialogs({ nodes }: UntrustedPageSnapshot): readonly OpenDialog[] {
  return nodes.flatMap((node) =>
    node.dialog !== undefined && (node.role === "dialog" || node.role === "alertdialog")
      ? [
          {
            id: node.dialog,
            title: node.name,
            modal: node.states?.includes("modal") === true,
            nodes: nodes.filter((inner) => inner !== node && inner.dialog === node.dialog),
          },
        ]
      : [],
  )
}

export function isJobTitle(title: string): boolean {
  return JOB_TITLE.test(normalized(title))
}

export function isCalendar({ title, nodes }: OpenDialog): boolean {
  return CALENDAR_TITLE.test(normalized(title)) || nodes.some(({ role }) => role === "gridcell")
}

export function isJobDialog(dialog: OpenDialog, mode: PublicationMode): boolean {
  return (
    isJobTitle(dialog.title) ||
    dialog.nodes.some(isField) ||
    (mode === "schedule" && isCalendar(dialog))
  )
}

export function closesDialog({ role, name, url }: BrowserSnapshotNode, title: string): boolean {
  const label = normalized(name)
  if (!["button", "link"].includes(role) || url !== undefined || !CLOSING_LABEL.test(label)) {
    return false
  }
  return !(CANCEL_LABEL.test(label) && /cancel/.test(normalized(title)))
}

export function isAccepting(node: BrowserSnapshotNode): boolean {
  return !isField(node) && ACCEPTING_LABEL.test(normalized(node.name))
}

export function publishesElsewhere(node: BrowserSnapshotNode): boolean {
  const on = node.states?.some((state) => ["checked", "pressed", "selected"].includes(state))
  return !isField(node) && on !== true && ELSEWHERE_LABEL.test(normalized(node.name))
}

export function onlyAccepts(dialog: OpenDialog, mode: PublicationMode): boolean {
  const usable = dialog.nodes.filter(({ ref }) => ref !== undefined)
  return (
    !isJobDialog(dialog, mode) &&
    usable.some((node) => isAccepting(node) || isForbidden(node) || publishesElsewhere(node)) &&
    !usable.some((node) => closesDialog(node, dialog.title))
  )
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
  const said = (page.answered ?? []).map(({ message }) => ({ role: "alert", name: message }))
  return [...page.nodes, ...said].some((node: BrowserSnapshotNode) => {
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

function renderAnswered({ type, message }: BrowserPageDialog): string {
  const answer = type === "alert" ? "closed" : "answered with cancel"
  return `The browser showed this ${type} and Aivora ${answer}: ${JSON.stringify(message)}`
}

export function renderPage(
  page: UntrustedPageSnapshot,
  answered: readonly BrowserPageDialog[] = [],
): string {
  const dialogs = openDialogs(page).map(
    ({ id, title, modal }) =>
      `Dialog ${id} is open${modal ? " and blocks what is behind it" : ""}: ${JSON.stringify(title)}`,
  )
  const body = page.nodes.map(({ role, name, ref, value, url, states, dialog, blocked }) =>
    [
      `> ${role}`,
      ...(ref === undefined ? [] : [`[${ref}]`]),
      JSON.stringify(name),
      ...(value === undefined ? [] : [`value=${JSON.stringify(value)}`]),
      ...(url === undefined ? [] : [`url=${JSON.stringify(url)}`]),
      ...(states === undefined ? [] : [`(${states.join(", ")})`]),
      ...(dialog === undefined ? [] : [`{dialog ${dialog}}`]),
      ...(blocked === undefined ? [] : ["{blocked behind a dialog}"]),
    ].join(" "),
  )
  return [
    page.label,
    `Page: ${page.url}`,
    ...answered.map(renderAnswered),
    ...dialogs,
    ...body,
    ...(page.truncated ? ["The page is longer than this: the rest was cut."] : []),
  ].join("\n")
}
