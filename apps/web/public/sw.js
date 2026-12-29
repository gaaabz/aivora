const PAGES = ["/", "/vincular"]
const UNANSWERED = [502, 503, 504]
const WAIT_MS = 8000

const STYLE = `
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; background: #0a0a0b; color: #ededef; font: 16px/1.5 system-ui, sans-serif; }
  main { box-sizing: border-box; width: min(100%, 26rem); padding: 1.5rem; }
  h1 { margin: 0 0 .5rem; font-size: 1.25rem; }
  p { margin: 0 0 1.25rem; color: #a1a1aa; }
  button { width: 100%; min-height: 44px; padding: .75rem; border: 0; border-radius: .5rem; background: #d14700; color: #ffffff; font: 600 1rem system-ui, sans-serif; }
  button:disabled { opacity: .5; }
  button:focus-visible { outline: 2px solid #ededef; outline-offset: 2px; }
`

const SCRIPT = `
  const button = document.querySelector("button")
  let timer
  const retry = async () => {
    if (button.disabled) return
    clearTimeout(timer)
    button.disabled = true
    button.textContent = "Buscando tu PC…"
    const answer = await fetch("/", { cache: "no-store", signal: AbortSignal.timeout(${WAIT_MS}) }).catch(() => undefined)
    if (answer?.ok) return location.reload()
    button.disabled = false
    button.textContent = "Reintentar"
    timer = setTimeout(retry, 5000)
  }
  button.addEventListener("click", retry)
  addEventListener("online", retry)
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") retry() })
  timer = setTimeout(retry, 5000)
`

function offlinePage() {
  const nonce = crypto.randomUUID()
  const body = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0a0a0b">
<title>Aivora</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>
<h1>Tu PC no responde</h1>
<p>Comprueba que está encendida, que Aivora está abierta y que Tailscale está conectado en los dos equipos. Esta página se abrirá sola cuando responda.</p>
<button type="button">Reintentar</button>
</main>
<script type="module" nonce="${nonce}">${SCRIPT}</script>
</body>
</html>
`
  return new Response(body, {
    status: 503,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  })
}

async function openPage(request) {
  const answer = await fetch(request, { signal: AbortSignal.timeout(WAIT_MS) }).catch(
    () => undefined,
  )
  return answer === undefined || UNANSWERED.includes(answer.status) ? offlinePage() : answer
}

self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))
self.addEventListener("fetch", (event) => {
  const { request } = event
  if (request.mode !== "navigate" || !PAGES.includes(new URL(request.url).pathname)) return
  event.respondWith(openPage(request))
})
