# Migración a Electron — reset con una sola vista

Este documento define cómo nace Aivora: **un reset, no un port**. Una sola vista —`chat`— que es una
copia fiel de la de t3code, corriendo sobre Electron y conectada al harness descrito en
`HARNESS-CONTRACT.md`.

No se importa nada de la app anterior. Esa app queda como implementación de referencia
legible, nunca como dependencia.

## Referencia

| Dato | Valor |
|---|---|
| Clon local | `<t3code>` (sólo lectura) |
| Licencia | **MIT** — se copia conservando el aviso en `LICENSE-t3code.md` y una nota en el README |
| Superficie de chat | `apps/web/src/components/chat/` — **298 archivos, 70.918 líneas** (sin tests) |
| Primitivos | `apps/web/src/components/ui/` — 62 archivos |
| Tokens | `apps/web/src/index.css` — 2.735 líneas |

## Qué significa "copia"

La vista de chat **no son 298 archivos**: son 298 archivos más 17 roots de su app (`lib` 133 imports,
`state` 58, `i18n` 45, `hooks` 33, y stores propios). Copiarla entera arrastra media aplicación de otro
producto, con su multi-entorno, su i18n y su capa RPC.

Por eso la copia se define en tres niveles, medidos.

**Por qué no IPC:** el chat de t3code no pasa por IPC. Su renderer hace `fetch` (80 llamadas) contra
`apps/desktop/backend` en `127.0.0.1`, con bearer token (`DesktopLocalEnvironmentAuth`); el IPC queda para
ventana, permisos, preview y settings. Copiar esa estructura es lo que permite copiar también su capa de
estado en vez de reescribirla (H-021).
| Nivel | Qué | Volumen | Regla |
|---|---|---|---|
| **A — copia literal** | 45 de 166 `.tsx` del chat sin `state`/`rpc`/`i18n` + los 62 primitivos + los helpers de `lib` que sólo formatean | ~107 archivos | Se copian **byte a byte**, incluidas sus clases. No se "mejoran" |
| **B — copia y recableado** | timeline, fila de mensaje de usuario, work log, composer y su send, picker de modelo/effort, adjuntos, **más su capa de estado (`state/`, 88 archivos) y el cliente que hace `fetch` al backend** | ~113 archivos | Se copia el markup y el cliente; se recablea el contrato de datos a **nuestro** backend, y se elimina su `i18n` y su multi-entorno |
| **C — reescritura** | sus stores ligados a entorno (`rightPanelStore`, `uiStateStore`), router, i18n, el concepto de workspace/proyecto múltiple | — | No se copian. No tenemos ese producto |

**Regla de fidelidad:** en A y B se conserva la cadena de clases de t3code sin reinterpretarla, y se
copian los tokens de `index.css` (subconjunto: color, tipo, radios, geometría) para que el resultado sea
el mismo, no un parecido. Toda desviación se registra en `docs/DECISIONS.md`.

## Stack

Electron + Vite + React 19 + TypeScript estricto + Tailwind 4 + shadcn/base-mira sobre Base UI + `cva` +
`cn` + `lucide-react` + `shiki`. **Sin router**: una vista no necesita enrutador. **Sin i18n en el primer
corte**: los textos van en español inline, y se extraen cuando exista una segunda vista.

## Topología — la de t3code

t3code es Electron y **no** pasa el chat por IPC: el renderer habla por HTTP con un proceso backend.
Copiamos ese modelo en lugar de inventar uno (H-021).

| Proceso | Responsabilidad |
|---|---|
| **main** | Ventana, ciclo de vida, keychain, updater, diálogos de permiso. Supervisa el backend. |
| **preload** | Puente explícito para lo de escritorio; lista cerrada de canales |
| **renderer** | La vista de chat: React + la capa de estado copiada de t3code. Sin `fs`, sin procesos, sin secretos |
| **backend** | Dueño del store SQLite, del harness (capacidades, permisos, auditoría, límites) y del cliente ACP. Escucha en `127.0.0.1` con bearer por arranque y chequeo de `Origin` |
| **agente** (hijo, externo) | CLI del LLM hablando ACP, lanzada por el backend |

Reglas del canal, no negociables: bind sólo a loopback, un bearer nuevo por arranque que nunca toca el
disco en claro, `Origin` validado, y ningún endpoint que acepte una ruta fuera del scope otorgado.

## Datos locales

Los registros viven en `aivora.db`, una base SQLite dentro de la carpeta de datos (`node:sqlite`). Solo la
abre el backend, en `apps/backend/src/database.ts`.

| Tabla | Qué guarda |
|---|---|
| `records` | Un registro JSON por clave: clientes, lotes, tareas, publicaciones, rutinas, estado de cada chat, biblioteca y marca de cada cliente, transcripciones y ajustes de memoria. La clave es la ruta del archivo que lo guardaba antes |
| `history` | El historial visible de los chats, con una fila por turno y por mensaje. Solo se escribe lo que cambió, así que no se recorta |

- **Versión:** `PRAGMA user_version`. Una base de una versión más nueva o dañada se rechaza sin tocarla y el
  backend no arranca.
- **Primer arranque:** los JSON anteriores se importan en una sola transacción. Si se corta, no queda nada y el
  siguiente arranque la repite. Los originales no se cambian y después ya no se leen. Borrar un chat o un vídeo
  sí borra su original.
- **Copia de seguridad:** con Aivora cerrada, `aivora.db` basta. Si la app murió de golpe, hay que copiar también
  `aivora.db-wal`.
- **Siguen siendo archivos:** imágenes, vídeos, adjuntos, la fuente de cada diseño (`*.source.json`), claves y
  accesos cifrados, `providers-settings.json`, cachés y marcas de lo instalado. Engram tiene su propia base.

## Slices

Cada slice cierra con criterios observables y sus checks. Ninguno avanza sin el anterior verde.

### M1 · Fundación (2–3 días)
Repo Electron+Vite+React+TS, una ventana, `contextIsolation` on y `nodeIntegration` off, **proceso backend
con bearer + bind a loopback**, tokens de t3code copiados, Tailwind 4 configurado, `pnpm check` (lint +
tipos + tests) corriendo.
**Acepta:** `pnpm dev` abre la ventana; un `fetch` autenticado contra el backend devuelve `pong`; el
mismo `fetch` sin bearer o con `Origin` ajeno devuelve 401; el renderer no tiene acceso a `require` ni a
`fs`; el backend muere si muere main.

### M2 · Primitivos (1 día)
Copia de `components/ui` (62), `lib/utils` (`cn` + `extendTailwindMerge`), `LICENSE-t3code.md`.
**Acepta:** una página de muestra renderiza button/input/select/dialog/tabs y `pnpm check` pasa; cero
archivos modificados respecto del original (diff vacío salvo el aviso de licencia).

### M3 · Chat estático (3–4 días)
Copia del nivel A y del esqueleto del timeline, alimentado por un **fixture** de eventos ACP congelado.
Sin agente, sin host.
**Acepta:** el fixture se dibuja como en t3code (comparación lado a lado en pantalla completa: filas de
usuario, work log, tool calls, mensajes del asistente, composer con picker); ningún componente importa
`state`/`rpc`/`i18n`.

### M4 · ACP vivo (4–6 días)
Adaptador ACP **en el backend**, spawn del agente como hijo, stream de eventos **persistido verbatim** y
servido por HTTP al renderer. El renderer deja de usar el fixture.
**Acepta:** se escribe un prompt y se ve la respuesta del agente en streaming; matar el agente deja la
sesión en estado `failed` con el motivo; cerrar y reabrir la ventana reconstruye la sesión desde el
store; el stream se puede leer con `curl` con el bearer, sin abrir la UI.

### M5 · Harness mínimo (4–5 días)
En el backend: registro de capacidades con **una** skill y **una** tool, verificación de manifiesto,
chequeo de permisos, log de auditoría append-only y kill switch. El renderer sólo muestra consentimientos
y resultados, nunca decide un permiso.
**Acepta:** instalar la skill exige consentimiento y queda auditado; una tool sin permiso declarado es
rechazada con un error legible; el kill switch corta una sesión en curso; el audit registra digest y no
argumentos.

### M6 · Paridad y pulido (2–3 días)
Pasada visual contra t3code en la misma pantalla, deltas registrados, estados vacío/error/carga.
**Acepta:** lista de deltas conscientes con su razón; ninguna diferencia visual no explicada.

**Total: 15–21 días de trabajo de una persona**, dominado por M4 y M5, no por la copia.

## Fuera de alcance (explícito)

Calendario, clientes, planificación, propuestas, marketplace, entregas, media/video, webview embebido,
multi-entorno, i18n, cloud y todo lo que el harness todavía no garantiza. Cuando exista una segunda vista,
este documento se reemplaza por el plan de esa vista.

## Riesgos

1. **Gravedad de las 71k líneas.** La tentación de "ya que estamos, copio también…" es el riesgo
   principal. El nivel C existe para cortar eso: si un archivo importa `state`, `rpc` o `i18n`, no se
   copia.
2. **Dependencias invisibles de los primitivos.** Los 62 de `components/ui` traen `closing-positioner`,
   `dialog-styles`, `input-group` y otros que se comportan distinto sin sus tokens. Se copia el
   subconjunto de `index.css` en M1, antes de M2.
3. **Licencia.** MIT permite la copia; hay que conservar el aviso y decirlo en el README. Sin eso, el
   reset nace con una deuda legal.
4. **El chat es la vista más difícil de t3code.** Elegirla como punto de partida maximiza la fidelidad
   buscada y también la superficie: por eso M3 usa un fixture antes de tocar ACP.

## Definición de hecho

Una ventana Electron, una vista, que conversa con un agente real por ACP, dibuja lo que el agente produjo
sin reinterpretarlo, lo persiste, lo audita y lo puede cortar — y que un desconocido no distingue de
t3code mirando la pantalla.
