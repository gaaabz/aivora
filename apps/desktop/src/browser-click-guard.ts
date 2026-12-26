import { type BrowserAgentTarget, socialNetwork } from "@aivora/contracts"
import { isSignInPage } from "./browser-policy.ts"

export interface ClickTarget extends BrowserAgentTarget {
  readonly labels: readonly string[]
  readonly field: boolean
}

const SHORT_LABEL = 60
const WRITING_PATHS: ReadonlySet<string> = new Set([
  "ad_center",
  "ads",
  "adsmanager",
  "cart",
  "checkout",
  "coin",
  "composer",
  "create",
  "delete",
  "dialog",
  "edit",
  "logout",
  "logout.php",
  "pay",
  "payments",
  "plugins",
  "privacy",
  "recharge",
  "settings",
  "sharer",
  "sharer.php",
  "tiktokstudio",
  "upload",
])
const WRITES =
  /\b(publica|publicar|publish|post|postear|crear|create|new post|nueva publicacion|programar|schedule|promocionar|boost|comentar|comenta|comment|responder|reply|me gusta|like|love|me encanta|reaccionar|react|no me gusta|dislike|unlike|seguir|sigue|siguiendo|follow|following|unfollow|dejar de seguir|solicitar|request|unirte|unirse|join|agregar|anadir|add|suscribir\w*|subscribe|mensaje|message|enviar|send|compartir|comparte|share|repost|republicar|guardar|save|favorit\w+|comprar|compra|buy|shop|pagar|pay|donar|donate|eliminar|borrar|delete|remove|quitar|editar|edit|ocultar|hide|bloquear|block|denunciar|reportar|report|silenciar|mute|ajustes|configuracion|settings|cambiar|change|aceptar|accept|confirmar|confirm|permitir|allow|activar|desactivar|turn (on|off)|cerrar sesion|log ?out|sign out|llamar|call|reservar|book|registrar\w*|sign up|crear cuenta|subir|upload|votar|vote)\b/
const THING =
  "(foto|fotos|publicacion|publicaciones|video|videos|reel|reels|historia|historias|diapositiva|elemento|photo|photos|post|posts|slide|story|stories|item)"
const SIGN_IN = "(iniciar sesion|inicia sesion|entrar|log ?in|sign in)"
const READS = new RegExp(
  `^(?:${[
    `(\\.{3}|…)? ?(ver|mostrar|leer|cargar|see|show|view|read|load)? ?(mas|more)`,
    "ver menos|see less",
    `(ver|mostrar|cargar|see|show|view|load) .{0,30}(comentarios?|comments?|respuestas?|replies|traduccion|translation|original|todo|todos|todas|all|mas|more)`,
    `(\\d[\\d.,]* ?(k|m|mil|mill\\.?)? )?(comentarios|comments|respuestas|replies)`,
    `(siguiente|anterior|next|previous|prev)( ${THING})?`,
    `${THING} (siguiente|anterior)`,
    `cerrar|close|volver|atras|back|go back|ahora no|not now`,
    `fotos|publicaciones|videos|reels|historias|photos|posts|stories|todo|todos|all|informacion|about|etiquetadas|tagged|destacados|highlights`,
    `reproducir|pausar|pausa|play|pause`,
    "rechazar( las)? cookies( opcionales)?|decline optional cookies|only allow essential cookies|permitir solo cookies necesarias",
    SIGN_IN,
  ].join("|")})$`,
)
const SIGN_IN_LABEL = new RegExp(`^${SIGN_IN}$`)

const FORBIDDEN =
  "Aquí el navegador solo sirve para mirar: no puedes publicar, comentar, reaccionar, seguir, escribir mensajes, comprar, borrar ni cambiar ajustes."
const UNSURE =
  "No está claro qué hace ese elemento, así que no se pulsó. Prueba con un enlace o un botón de lectura."

function plain(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim()
}

function writes(label: string): boolean {
  return label.length <= SHORT_LABEL && WRITES.test(label)
}

export function isReadablePage(url: string): boolean {
  if (socialNetwork(url) === undefined) return false
  return !new URL(url).pathname
    .toLowerCase()
    .split("/")
    .some((segment) => WRITING_PATHS.has(segment))
}

export function clickProblem({ role, name, labels, link, field }: ClickTarget): string | undefined {
  const label = plain(name)
  const inner = labels.map(plain).filter((text) => text !== "" && text !== label)
  if (field) return FORBIDDEN
  if (inner.some((text) => writes(text) && !READS.test(text))) return FORBIDDEN
  if (role === "link" && link !== undefined) {
    if (SIGN_IN_LABEL.test(label) && isSignInPage(link)) return undefined
    if (!isReadablePage(link)) return FORBIDDEN
    return writes(label) && !READS.test(label) ? FORBIDDEN : undefined
  }
  if (role !== "button" && role !== "tab") return UNSURE
  if (READS.test(label)) return undefined
  return writes(label) ? FORBIDDEN : UNSURE
}
