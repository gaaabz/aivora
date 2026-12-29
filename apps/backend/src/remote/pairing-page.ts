import { REMOTE_KEY_ITEM, REMOTE_PAIR_PATH, REMOTE_SESSION_PATH } from "@aivora/contracts"

const STYLE = `
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; background: #0a0a0b; color: #ededef; font: 16px/1.5 system-ui, sans-serif; }
  main { box-sizing: border-box; width: min(100%, 26rem); padding: 1.5rem; }
  h1 { margin: 0 0 .5rem; font-size: 1.25rem; }
  p { margin: 0 0 1.25rem; color: #a1a1aa; }
  label { display: block; margin-bottom: .5rem; font-weight: 500; }
  input { box-sizing: border-box; width: 100%; padding: .75rem; border: 1px solid #3f3f46; border-radius: .5rem; background: #141416; color: inherit; font: 1.25rem ui-monospace, monospace; letter-spacing: .1em; text-transform: uppercase; }
  button { width: 100%; margin-top: 1rem; padding: .75rem; border: 0; border-radius: .5rem; background: #d14700; color: #ffffff; font: 600 1rem system-ui, sans-serif; }
  button:disabled { opacity: .5; }
  input:focus-visible, button:focus-visible { outline: 2px solid #ededef; outline-offset: 2px; }
  [role=alert] { margin: 1rem 0 0; color: #fca5a5; }
`

const SCRIPT = `
  const STORED = "${REMOTE_KEY_ITEM}"
  const form = document.querySelector("form")
  const input = document.querySelector("input")
  const button = document.querySelector("button")
  const intro = document.querySelector("#intro")
  const problem = document.querySelector("[role=alert]")
  const code = location.hash.slice(1)
  history.replaceState(null, "", location.pathname)
  input.value = code
  let timer

  const say = (text) => { problem.textContent = text; problem.hidden = text === "" }
  const ask = (text) => { clearTimeout(timer); form.hidden = false; intro.textContent = text }

  const check = async () => {
    const key = localStorage.getItem(STORED)
    if (key === null) return ask("Escribe el código que muestra Aivora en Ajustes > Dispositivos.")
    try {
      const answer = await fetch("${REMOTE_SESSION_PATH}", { headers: { authorization: "Bearer " + key } })
      if (answer.status === 401) {
        localStorage.removeItem(STORED)
        return ask("Este dispositivo ya no tiene acceso. Para volver a entrar, vincúlalo con un código nuevo.")
      }
      if (!answer.ok) throw new Error()
      if ((await answer.json()).permission === "device") return location.replace("/")
      form.hidden = true
      say("")
      intro.textContent = "Este dispositivo está vinculado con Aivora."
    } catch {
      form.hidden = true
      intro.textContent = "Este dispositivo está vinculado, pero ahora no llega a Aivora. Se intentará de nuevo."
    }
    clearTimeout(timer)
    timer = setTimeout(check, 3000)
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault()
    button.disabled = true
    say("")
    try {
      const answer = await fetch("${REMOTE_PAIR_PATH}", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: input.value }),
      })
      const body = await answer.json()
      if (answer.ok) {
        localStorage.setItem(STORED, body.key)
        input.value = ""
        await check()
      } else say(body.message)
    } catch {
      say("No se pudo contactar con Aivora. Comprueba que la PC está encendida y que Tailscale está conectado en los dos equipos.")
    }
    button.disabled = false
  })

  if (code === "") check()
  else ask("Pulsa Vincular para conectar este dispositivo con Aivora.")
`

export function pairingPage(nonce: string): {
  readonly body: string
  readonly headers: Readonly<Record<string, string>>
} {
  return {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
    body: `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0a0a0b">
<title>Vincular con Aivora</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>
<h1>Vincular con Aivora</h1>
<p id="intro" role="status">Comprobando…</p>
<form hidden>
<label for="code">Código</label>
<input id="code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="16" required>
<button type="submit">Vincular</button>
</form>
<p role="alert" hidden></p>
</main>
<script type="module" nonce="${nonce}">${SCRIPT}</script>
</body>
</html>
`,
  }
}
