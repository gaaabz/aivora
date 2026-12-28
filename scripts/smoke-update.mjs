import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import {
  APP,
  capture,
  close,
  connect,
  DATA,
  debugging,
  debuggingArgs,
  EVIDENCE,
  expect,
  install,
  open,
  pause,
  powershell,
  reportFailure,
  running,
  runningApps,
  SHORTCUTS,
  until,
} from "./lib/installed-app.mjs"

const [from, to, port] = process.argv.slice(2)
const packageOf = (version) =>
  resolve("dist/update-test", version, "out", `Aivora-Setup-${version}-x64.exe`)
const NEXT = packageOf(to)
const PUBLISHED = readFileSync(NEXT)
const NOTES = `<h2>Novedades</h2><ul><li>Un botón <strong>nuevo</strong></li>
<li><img src=x onerror="document.title='tomada'">Texto con <a href="https://example.com">enlace</a></li></ul>
<script>document.title = "tomada"</script>`
const LATEST = `${readFileSync(join(NEXT, "../latest.yml"), "utf8").trim()}\nreleaseNotes: ${JSON.stringify(NOTES)}\n`
const CLIENT = "Panadería de ejemplo"
const QUESTION = "Pregunta de ejemplo"
const AGENT = join(tmpdir(), "agente-de-prueba.exe")
const COOKIE = { name: "ejemplo", value: "sigue", url: "https://www.tiktok.com/" }
const PILL = `document.querySelector('[data-slot-name="update-button"] button')`
const ROW = `[...document.querySelectorAll('[role="dialog"] section')]
  .find((section) => section.querySelector("h3")?.textContent === "Aplicación")`
const DIALOG = `document.querySelector('[role="alertdialog"]')`
let mode = "sin-archivos"

const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname
  if (path === "/latest.yml" && mode !== "sin-archivos") {
    response.end(LATEST)
    return
  }
  if (path !== `/${basename(NEXT)}` || mode === "sin-archivos") {
    response.writeHead(404).end()
    return
  }
  response.writeHead(200, { "content-length": PUBLISHED.length })
  if (mode === "alterado") {
    const other = Buffer.from(PUBLISHED)
    other[other.length >> 1] ^= 1
    response.end(other)
    return
  }
  const step = Math.ceil(PUBLISHED.length / 40)
  for (let at = 0; at < PUBLISHED.length && !response.destroyed; at += step) {
    if (mode === "cortada" && at > PUBLISHED.length / 3) {
      response.destroy()
      return
    }
    response.write(PUBLISHED.subarray(at, at + step))
    await pause(150)
  }
  response.end()
})
const listen = () => new Promise((done) => server.listen(Number(port), "127.0.0.1", done))

async function click(window, element) {
  const [x, y] = await until(`que se pueda pulsar ${element}`, () =>
    window.run(`(() => {
      const target = ${element}
      if (!target || target.disabled) return null
      const { x, y, width, height } = target.getBoundingClientRect()
      const at = [x + width / 2, y + height / 2]
      return target.contains(document.elementFromPoint(...at)) ? at : null
    })()`),
  )
  const mouse = (type, more) => window.call("Input.dispatchMouseEvent", { type, x, y, ...more })
  await mouse("mouseMoved")
  await mouse("mousePressed", { button: "left", clickCount: 1 })
  await mouse("mouseReleased", { button: "left", clickCount: 1 })
}

const label = (window) => window.run(`${PILL}?.getAttribute("aria-label") ?? ""`)
const state = (window) => window.run("window.aivora.appUpdate()")
const button = (text) =>
  `[...document.querySelectorAll('[role$="dialog"] button')].find((one) => one.textContent === "${text}")`

async function openVersion(window) {
  await click(window, `document.querySelector('button[aria-label="Ajustes"]')`)
  await until("la fila de la versión", () => window.run(`Boolean(${ROW})`))
  await window.run(`${ROW}.scrollIntoView({ block: "center" })`)
  await pause(400)
}

async function closeVersion(window) {
  await until("que se cierren los ajustes", async () => {
    if (await window.run(`!${ROW}`)) return true
    for (const type of ["keyDown", "keyUp"]) {
      await window.call("Input.dispatchKeyEvent", {
        type,
        key: "Escape",
        windowsVirtualKeyCode: 27,
      })
    }
    return false
  })
}

async function cookies(window, clientId, save) {
  await window.run(`window.aivora.browser.open(undefined, ${JSON.stringify(clientId)})
    .then(() => true, () => true)`)
  const page = await connect(({ url }) => /^(https|chrome-error):/.test(url))
  if (save) {
    const expires = Date.now() / 1000 + 86_400
    await page.call("Network.setCookie", { ...COOKIE, expires })
  }
  const stored = await page.call("Network.getCookies", { urls: [COOKIE.url] })
  page.close()
  await window.run("window.aivora.browser.close()")
  return stored.cookies.find(({ name }) => name === COOKIE.name)?.value
}

function data(window) {
  return window.run(`(async () => {
    const { baseUrl, token } = await window.aivora.getBackendConfig()
    const headers = { authorization: "Bearer " + token }
    const { files } = await (await fetch(baseUrl + "/library", { headers })).json()
    const bytes = await Promise.all(files.map(async (file) => {
      const query = new URLSearchParams({ client: file.clientId, id: file.file.id, mime: file.file.mime })
      const answer = await fetch(baseUrl + "/library/files?" + query, { headers })
      return [answer.status, (await answer.blob()).size]
    }))
    return JSON.stringify({
      clients: (await window.aivora.listClients()).clients,
      vault: (await window.aivora.listVault()).vault,
      files,
      bytes,
      window: localStorage.getItem("ejemplo"),
      chat: document.querySelector('[data-slot-name="sidebar"]').innerText.includes("${QUESTION}"),
    })
  })()`)
}

async function firstOpening() {
  const window = await open()
  const saved = await window.run(`window.aivora.saveClient(
    { name: "${CLIENT}", initials: "PE", color: "#112233", brandNotes: "Notas de ejemplo" })`)
  expect(saved.ok, "hay un cliente inventado", saved)
  const clientId = saved.clients.find(({ name }) => name === CLIENT).id
  const secret = await window.run(`window.aivora.changeVault(
    { kind: "create", name: "Clave de ejemplo", purpose: "other", value: "valor-inventado" })`)
  expect(secret.ok, "hay una clave en la bóveda", secret)
  const file = await window.run(`(async () => {
    localStorage.setItem("ejemplo", "sigue")
    const { baseUrl, token } = await window.aivora.getBackendConfig()
    const canvas = new OffscreenCanvas(64, 64)
    canvas.getContext("2d").fillRect(0, 0, 40, 64)
    const answer = await fetch(
      baseUrl + "/library/files?" + new URLSearchParams({ client: "${clientId}", name: "ejemplo.png" }),
      { method: "POST", headers: { authorization: "Bearer " + token }, body: await canvas.convertToBlob() },
    )
    return [answer.status, await answer.text()]
  })()`)
  expect(file[0] === 200, "hay un archivo en la biblioteca", file)
  await window.run(
    `window.aivora.browser.profile({ operation: "enable_tiktok", clientId: "${clientId}" })`,
  )
  expect((await cookies(window, clientId, true)) === COOKIE.value, "hay una sesión de navegador")

  await click(window, button("Ahora no"))
  await openVersion(window)
  await click(window, `${ROW}.querySelector("[data-size=sm]")`)
  await until(
    "la respuesta de la búsqueda",
    async () => (await state(window)).status === "up-to-date",
  )
  expect(
    await window.run(
      `${ROW}.innerText.includes("Al día") && !${ROW}.querySelector("[role=alert]")`,
    ),
    "una versión publicada sin sus archivos no se enseña como error",
  )
  await capture(window, "ajustes-al-dia")

  server.close()
  server.closeAllConnections()
  await click(window, `${ROW}.querySelector("[data-size=sm]")`)
  const reason = await until("el motivo del fallo", () =>
    window.run(`${ROW}.querySelector("[role=alert]")?.textContent`),
  )
  expect(reason === "No hay conexión con el servidor de actualizaciones.", "sin conexión", reason)
  await capture(window, "ajustes-sin-conexion")
  await closeVersion(window)
  await listen()
  await close(window)
  return clientId
}

async function failedDownload(window, wanted, name) {
  mode = name
  const before = await label(window)
  await click(window, PILL)
  const shown = await until(
    `el fallo de la descarga (${name})`,
    async () => {
      const text = await label(window)
      return text !== before && text.includes("falló") && text
    },
    120,
  )
  expect(shown.endsWith(wanted), `${name}: la descarga se descarta y dice por qué`, shown)
  const now = await state(window)
  expect(now.currentVersion === from && now.status === "available", `${name}: se puede reintentar`)
  await window.run("window.aivora.listClients()")
  await pause(500)
  await capture(window, `boton-descarga-${name}`)
}

async function startWork(window) {
  powershell(`Add-Type -OutputType ConsoleApplication -OutputAssembly "${AGENT}" -TypeDefinition '
    public class Agent {
      public static void Main(string[] args) {
        if (args.Length > 0 && args[0] == "--version") System.Console.WriteLine("2.1.0 (Claude Code)");
        else System.Threading.Thread.Sleep(-1);
      }
    }'`)
  const sent = await window.run(`(async () => {
    await window.aivora.setProviderSettings({
      operation: "upsert",
      instanceId: "claude",
      instance: { driver: "claude", enabled: true, config: { binaryPath: ${JSON.stringify(AGENT)} } },
    })
    return window.aivora.session.prompt("${QUESTION}", [], {
      threadId: "new-1",
      selection: { provider: "claude", instanceId: "claude", model: "sonnet", options: [] },
    })
  })()`)
  expect(sent.ok, "un agente empieza a trabajar", sent)
  await until("el trabajo en marcha", () => works(window))
}

const works = (window) =>
  window.run(
    `document.querySelector('[data-slot-name="sidebar-footer"]').innerText.includes("trabajando")`,
  )

async function download(window) {
  mode = "lenta"
  const seen = new Set()
  await click(window, PILL)
  await until(
    "la descarga completa",
    async () => {
      const percent = /\((\d+)%\)/.exec(await label(window))?.[1]
      if (percent !== undefined && !seen.has(percent)) {
        seen.add(percent)
        if (Number(percent) > 30 && !existsSync(join(EVIDENCE, "boton-descargando.png"))) {
          await capture(window, "boton-descargando")
        }
      }
      return (await state(window)).status === "downloaded"
    },
    120,
  )
  expect(seen.size > 2, "la descarga enseña el porcentaje", [...seen])
}

async function readNotes(window) {
  await window.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 600, y: 300 })
  await pause(400)
  const [x, y] = await window.run(`(() => {
    const { x, y, width, height } = ${PILL}.getBoundingClientRect()
    return [x + width / 2, y + height / 2]
  })()`)
  await window.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
  const notes = await until("las novedades junto al botón", () =>
    window.run(`document.querySelector("[data-slot=hover-card-content]")?.innerText`),
  )
  expect(
    notes.includes("Un botón nuevo") && notes.includes("Texto con enlace"),
    "las novedades se leen junto al botón",
    notes,
  )
  expect(
    await window.run(`document.title !== "tomada" &&
      !document.querySelector("[data-slot=hover-card-content] :is(img, script)")`),
    "las novedades son texto, no HTML",
  )
  await pause(300)
}

async function confirm(window) {
  await click(window, PILL)
  const shown = await until("la confirmación", () => window.run(`${DIALOG}?.innerText`))
  expect(
    shown.includes(`¿Instalar la actualización ${to} y reiniciar Aivora?`) &&
      shown.includes("Los trabajos en marcha se interrumpirán"),
    "la confirmación avisa de los trabajos en marcha",
    shown,
  )
  const focused = await window.run("document.activeElement.textContent")
  expect(focused === "Confirmar", "la confirmación empieza en Confirmar", focused)
  await pause(400)
}

async function updating() {
  const window = await open()
  const untouched = Date.now()
  await until("el botón", async () => (await label(window)).startsWith("Actualización"), 60)
  console.log(`OK  el botón aparece solo (${Date.now() - untouched} ms después de abrir)`)
  await capture(window, "boton-disponible")
  await failedDownload(
    window,
    "El archivo descargado no coincide con el publicado y se descartó.",
    "alterado",
  )
  await failedDownload(window, "La conexión se cortó.", "cortada")
  await startWork(window)
  await download(window)
  await pause(400)
  await readNotes(window)
  await capture(window, "boton-descargada-y-novedades")
  await openVersion(window)
  await capture(window, "ajustes-instalar")
  await closeVersion(window)

  await confirm(window)
  await capture(window, "confirmacion")
  await click(window, button("Cancelar"))
  await until("que se cierre la confirmación", () => window.run(`!${DIALOG}`))
  await pause(1000)
  expect(
    (await state(window)).status === "downloaded" && (await works(window)),
    "cancelar no cambia nada y el trabajo sigue",
  )

  const before = await data(window)
  expect(JSON.parse(before).chat, "el chat está en la barra lateral")
  const old = lines(runningApps())
  const working = agents()
  console.log([`Antes de actualizar, puerto ${debugging.port}:`, ...old, ...working].join("\n"))
  expect(working.length > 0, "el agente está abierto")
  const oldPort = debugging.port
  debugging.port += 1
  powershell(`
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut("${SHORTCUTS[1]}")
    $link.Arguments = "${debuggingArgs().join(" ")}"
    $link.Save()
  `)
  const { child } = running()
  const gone = new Promise((done) => child.once("exit", done))
  await confirm(window)
  await click(window, button("Confirmar"))
  const started = Date.now()
  const code = await Promise.race([gone, pause(30_000).then(() => "sigue abierta")])
  const journal = existsSync(join(DATA, "aivora.db-wal"))
  expect(code === 0, `la ${from} se cierra sola`, code)
  expect(!journal, "la base de datos queda cerrada antes de instalar")
  await pause(500)
  console.log(running().output.trim().split("\n").slice(-8).join("\n"))
  window.close()
  return { before, old, oldPort, working, started }
}

const lines = (text) => text.split(/\r?\n/).filter(Boolean)
const agents = () => lines(runningApps(`$_.Name -eq "${basename(AGENT)}"`))

function holders(port) {
  return lines(
    powershell(`
      Get-NetTCPConnection -LocalPort ${port} -ErrorAction SilentlyContinue | ForEach-Object {
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId = $($_.OwningProcess)"
        "$($_.State) hacia $($_.RemotePort), de $($_.OwningProcess) $($owner.Name) $($owner.CreationDate)"
      }`),
  )
}

function photograph(name) {
  powershell(`
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $screen = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $picture = New-Object System.Drawing.Bitmap $screen.Width, $screen.Height
    [System.Drawing.Graphics]::FromImage($picture).CopyFromScreen($screen.Location, [System.Drawing.Point]::Empty, $screen.Size)
    $picture.Save("${join(EVIDENCE, `${name}.png`)}")
  `)
}

async function reopened({ old, oldPort, working, started }) {
  let seen = ""
  const look = () => {
    const now = [
      ...holders(oldPort).map((one) => `puerto ${oldPort}: ${one}`),
      ...lines(
        runningApps(`$_.ExecutablePath -like "*aivora*" -or $_.Name -eq "${basename(AGENT)}"`),
      ),
    ].join("\n")
    if (now !== seen) console.log(`A los ${Date.now() - started} ms:\n${now}`)
    seen = now
  }
  const id = await until(
    "que Aivora vuelva a abrirse sola",
    () => {
      look()
      return powershell(`(Get-Process -Name "${basename(APP, ".exe")}" -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne 0 }).Id`)
    },
    120,
  )
  console.log(`OK  Aivora vuelve a abrirse sola (${Date.now() - started} ms después de confirmar)`)
  console.log(powershell(`(Get-CimInstance Win32_Process -Filter "ProcessId = ${id}").CommandLine`))
  await until(
    `que nadie conserve el puerto de la ${from}`,
    () => {
      look()
      return !holders(oldPort).some((one) => one.startsWith("Listen"))
    },
    20,
  )
  const product = powershell(`(Get-Item -LiteralPath "${APP}").VersionInfo.ProductVersion`)
  expect(product.startsWith(to), `el programa instalado es ${to}`, product)
  const now = lines(runningApps())
  expect(!now.some((one) => old.includes(one)), `no queda ningún proceso de la ${from}`, now)
  const left = agents()
  expect(!left.some((one) => working.includes(one)), "no queda el agente que trabajaba", left)
  photograph("reabierta-sola")
  return id
}

async function updated(clientId, id, before) {
  const window = await connect()
  await until("la interfaz", () =>
    window.run("document.querySelector('#root')?.innerText.includes('Pregunta')"),
  )
  expect((await state(window)).currentVersion === to, `la ventana dice ${to}`)
  const after = await data(window)
  expect(after === before, "clientes, claves, archivos y chats siguen igual", { before, after })
  expect(!(await works(window)), "el trabajo interrumpido no se queda a medias")
  expect((await cookies(window, clientId, false)) === COOKIE.value, "sigue la sesión de navegador")
  await openVersion(window)
  await click(window, `${ROW}.querySelector("[data-size=sm]")`)
  await until("Al día", () => window.run(`${ROW}.innerText.includes("Al día")`))
  expect((await state(window)).status === "up-to-date", `la ${to} está al día`)
  await capture(window, "reabierta-en-la-nueva")
  expect(window.problems.length === 0, "la ventana no da errores", window.problems)
  window.close()
  spawnSync("taskkill", ["/PID", id])
  await until(
    "que no quede ningún proceso",
    () => runningApps() === "" && agents().length === 0,
    20,
  )
  console.log("OK  no queda ningún proceso de Aivora")
}

async function withoutTheAgent() {
  rmSync(AGENT, { recursive: true, maxRetries: 10, retryDelay: 200 })
  debugging.port += 1
  const window = await open()
  const { ok, refusal } = await window.run("window.aivora.listProviders()")
  expect(ok, "los proveedores responden cuando no está el agente que no contesta", refusal)
  await pause(1000)
  await capture(window, "segunda-apertura-de-la-nueva")
  await close(window)
}

async function explain() {
  const shown = await connect(undefined, 2).catch(() => undefined)
  if (shown !== undefined) {
    await capture(shown, "fallo")
    const seen = await shown.run(`Promise.all([
      window.aivora.appUpdate(),
      [...document.querySelectorAll('[role$="dialog"]')].map((one) => one.innerText.slice(0, 400)),
      document.querySelector('[data-slot-name="sidebar"]')?.innerText,
    ])`)
    console.error(JSON.stringify([await label(shown), ...seen], null, 1))
  }
  console.error(`Procesos: ${runningApps()}`)
  photograph("fallo-escritorio")
}

mkdirSync(EVIDENCE, { recursive: true })
try {
  await listen()
  install(packageOf(from), from)
  const clientId = await firstOpening()
  mode = "alterado"
  const { before, ...rest } = await updating()
  await updated(clientId, await reopened(rest), before)
  await withoutTheAgent()
} catch (error) {
  await explain().catch((cause) => console.error(cause))
  reportFailure(error)
  spawnSync("taskkill", ["/IM", basename(APP), "/T", "/F"])
} finally {
  server.close()
  server.closeAllConnections()
}
