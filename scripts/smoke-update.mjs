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
const NOTES = `<h2>What is new</h2><ul><li>A <strong>new</strong> button</li>
<li><img src=x onerror="document.title='taken'">Text with a <a href="https://example.com">link</a></li></ul>
<script>document.title = "taken"</script>`
const LATEST = `${readFileSync(join(NEXT, "../latest.yml"), "utf8").trim()}\nreleaseNotes: ${JSON.stringify(NOTES)}\n`
const CLIENT = "Example bakery"
const QUESTION = "Example question"
const AGENT = join(tmpdir(), "test-agent.exe")
const COOKIE = { name: "example", value: "kept", url: "https://www.tiktok.com/" }
const PILL = `document.querySelector('[data-slot-name="update-button"] button')`
const ROW = `[...document.querySelectorAll('[role="dialog"] section')]
  .find((section) => section.querySelector("h3")?.textContent === "Aplicación")`
const DIALOG = `document.querySelector('[role="alertdialog"]')`
let mode = "no-files"

const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname
  if (path === "/latest.yml" && mode !== "no-files") {
    response.end(LATEST)
    return
  }
  if (path !== `/${basename(NEXT)}` || mode === "no-files") {
    response.writeHead(404).end()
    return
  }
  response.writeHead(200, { "content-length": PUBLISHED.length })
  if (mode === "altered") {
    const other = Buffer.from(PUBLISHED)
    other[other.length >> 1] ^= 1
    response.end(other)
    return
  }
  const step = Math.ceil(PUBLISHED.length / 40)
  for (let at = 0; at < PUBLISHED.length && !response.destroyed; at += step) {
    if (mode === "cut" && at > PUBLISHED.length / 3) {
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
  const [x, y] = await until(`${element} to be clickable`, () =>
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
  await until("the version row", () => window.run(`Boolean(${ROW})`))
  await window.run(`${ROW}.scrollIntoView({ block: "center" })`)
  await pause(400)
}

async function closeVersion(window) {
  await until("the settings to close", async () => {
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
      window: localStorage.getItem("example"),
      chat: document.querySelector('[data-slot-name="sidebar"]').innerText.includes("${QUESTION}"),
    })
  })()`)
}

async function firstOpening() {
  const window = await open()
  const saved = await window.run(`window.aivora.saveClient(
    { name: "${CLIENT}", initials: "EB", color: "#112233", brandNotes: "Example notes" })`)
  expect(saved.ok, "there is an invented client", saved)
  const clientId = saved.clients.find(({ name }) => name === CLIENT).id
  const secret = await window.run(`window.aivora.changeVault(
    { kind: "create", name: "Example key", purpose: "other", value: "invented-value" })`)
  expect(secret.ok, "there is a key in the vault", secret)
  const file = await window.run(`(async () => {
    localStorage.setItem("example", "kept")
    const { baseUrl, token } = await window.aivora.getBackendConfig()
    const canvas = new OffscreenCanvas(64, 64)
    canvas.getContext("2d").fillRect(0, 0, 40, 64)
    const answer = await fetch(
      baseUrl + "/library/files?" + new URLSearchParams({ client: "${clientId}", name: "example.png" }),
      { method: "POST", headers: { authorization: "Bearer " + token }, body: await canvas.convertToBlob() },
    )
    return [answer.status, await answer.text()]
  })()`)
  expect(file[0] === 200, "there is a file in the library", file)
  await window.run(
    `window.aivora.browser.profile({ operation: "enable_tiktok", clientId: "${clientId}" })`,
  )
  expect((await cookies(window, clientId, true)) === COOKIE.value, "there is a browser session")

  await click(window, button("Ahora no"))
  await openVersion(window)
  await click(window, `${ROW}.querySelector("[data-size=sm]")`)
  await until("the answer of the search", async () => (await state(window)).status === "up-to-date")
  expect(
    await window.run(
      `${ROW}.innerText.includes("Al día") && !${ROW}.querySelector("[role=alert]")`,
    ),
    "a version published without its files is not shown as an error",
  )
  await capture(window, "settings-up-to-date")

  server.close()
  server.closeAllConnections()
  await click(window, `${ROW}.querySelector("[data-size=sm]")`)
  const reason = await until("the reason of the failure", () =>
    window.run(`${ROW}.querySelector("[role=alert]")?.textContent`),
  )
  expect(reason === "No hay conexión con el servidor de actualizaciones.", "no connection", reason)
  await capture(window, "settings-no-connection")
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
    `the failure of the download (${name})`,
    async () => {
      const text = await label(window)
      return text !== before && text.includes("falló") && text
    },
    120,
  )
  expect(shown.endsWith(wanted), `${name}: the download is discarded and says why`, shown)
  const now = await state(window)
  expect(now.currentVersion === from && now.status === "available", `${name}: it can be retried`)
  await window.run("window.aivora.listClients()")
  await pause(500)
  await capture(window, `button-download-${name}`)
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
  expect(sent.ok, "an agent starts to work", sent)
  await until("the work in progress", () => works(window))
}

const works = (window) =>
  window.run(
    `document.querySelector('[data-slot-name="sidebar-footer"]').innerText.includes("trabajando")`,
  )

async function download(window) {
  mode = "slow"
  const seen = new Set()
  await click(window, PILL)
  await until(
    "the complete download",
    async () => {
      const percent = /\((\d+)%\)/.exec(await label(window))?.[1]
      if (percent !== undefined && !seen.has(percent)) {
        seen.add(percent)
        if (Number(percent) > 30 && !existsSync(join(EVIDENCE, "button-downloading.png"))) {
          await capture(window, "button-downloading")
        }
      }
      return (await state(window)).status === "downloaded"
    },
    120,
  )
  expect(seen.size > 2, "the download shows the percentage", [...seen])
}

async function readNotes(window) {
  await window.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 600, y: 300 })
  await pause(400)
  const [x, y] = await window.run(`(() => {
    const { x, y, width, height } = ${PILL}.getBoundingClientRect()
    return [x + width / 2, y + height / 2]
  })()`)
  await window.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
  const notes = await until("the release notes next to the button", () =>
    window.run(`document.querySelector("[data-slot=hover-card-content]")?.innerText`),
  )
  expect(
    notes.includes("A new button") && notes.includes("Text with a link"),
    "the release notes can be read next to the button",
    notes,
  )
  expect(
    await window.run(`document.title !== "taken" &&
      !document.querySelector("[data-slot=hover-card-content] :is(img, script)")`),
    "the release notes are text, not HTML",
  )
  await pause(300)
}

async function confirm(window) {
  await click(window, PILL)
  const shown = await until("the confirmation", () => window.run(`${DIALOG}?.innerText`))
  expect(
    shown.includes(`¿Instalar la actualización ${to} y reiniciar Aivora?`) &&
      shown.includes("Los trabajos en marcha se interrumpirán"),
    "the confirmation warns about the work in progress",
    shown,
  )
  const focused = await window.run("document.activeElement.textContent")
  expect(focused === "Confirmar", "the confirmation starts on Confirmar", focused)
  await pause(400)
}

async function updating() {
  const window = await open()
  const untouched = Date.now()
  await until("the button", async () => (await label(window)).startsWith("Actualización"), 60)
  console.log(`OK  the button appears by itself (${Date.now() - untouched} ms after opening)`)
  await capture(window, "button-available")
  await failedDownload(
    window,
    "El archivo descargado no coincide con el publicado y se descartó.",
    "altered",
  )
  await failedDownload(window, "La conexión se cortó.", "cut")
  await startWork(window)
  await download(window)
  await pause(400)
  await readNotes(window)
  await capture(window, "button-downloaded-and-notes")
  await openVersion(window)
  await capture(window, "settings-install")
  await closeVersion(window)

  await confirm(window)
  await capture(window, "confirmation")
  await click(window, button("Cancelar"))
  await until("the confirmation to close", () => window.run(`!${DIALOG}`))
  await pause(1000)
  expect(
    (await state(window)).status === "downloaded" && (await works(window)),
    "cancelling changes nothing and the work goes on",
  )

  const before = await data(window)
  expect(JSON.parse(before).chat, "the chat is in the sidebar")
  const old = lines(runningApps())
  const working = agents()
  console.log([`Before updating, port ${debugging.port}:`, ...old, ...working].join("\n"))
  expect(working.length > 0, "the agent is open")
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
  const code = await Promise.race([gone, pause(30_000).then(() => "still open")])
  const journal = existsSync(join(DATA, "aivora.db-wal"))
  expect(code === 0, `${from} closes by itself`, code)
  expect(!journal, "the database is closed before installing")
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
        "$($_.State) to $($_.RemotePort), from $($_.OwningProcess) $($owner.Name) $($owner.CreationDate)"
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
      ...holders(oldPort).map((one) => `port ${oldPort}: ${one}`),
      ...lines(
        runningApps(`$_.ExecutablePath -like "*aivora*" -or $_.Name -eq "${basename(AGENT)}"`),
      ),
    ].join("\n")
    if (now !== seen) console.log(`After ${Date.now() - started} ms:\n${now}`)
    seen = now
  }
  const id = await until(
    "Aivora to open again by itself",
    () => {
      look()
      return powershell(`(Get-Process -Name "${basename(APP, ".exe")}" -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne 0 }).Id`)
    },
    120,
  )
  console.log(`OK  Aivora opens again by itself (${Date.now() - started} ms after confirming)`)
  console.log(powershell(`(Get-CimInstance Win32_Process -Filter "ProcessId = ${id}").CommandLine`))
  await until(
    `nobody to hold the port of ${from}`,
    () => {
      look()
      return !holders(oldPort).some((one) => one.startsWith("Listen"))
    },
    20,
  )
  const product = powershell(`(Get-Item -LiteralPath "${APP}").VersionInfo.ProductVersion`)
  expect(product.startsWith(to), `the installed program is ${to}`, product)
  const now = lines(runningApps())
  expect(!now.some((one) => old.includes(one)), `no process of ${from} is left`, now)
  const left = agents()
  expect(!left.some((one) => working.includes(one)), "the agent that was working is gone", left)
  photograph("reopened-by-itself")
  return id
}

async function updated(clientId, id, before) {
  const window = await connect()
  await until("the interface", () =>
    window.run("document.querySelector('#root')?.innerText.includes('Example question')"),
  )
  expect((await state(window)).currentVersion === to, `the window says ${to}`)
  const after = await data(window)
  expect(after === before, "clients, keys, files and chats are unchanged", { before, after })
  expect(!(await works(window)), "the interrupted work is not left half done")
  expect(
    (await cookies(window, clientId, false)) === COOKIE.value,
    "the browser session is still there",
  )
  await openVersion(window)
  await click(window, `${ROW}.querySelector("[data-size=sm]")`)
  await until("the up-to-date notice", () => window.run(`${ROW}.innerText.includes("Al día")`))
  expect((await state(window)).status === "up-to-date", `${to} is up to date`)
  await capture(window, "reopened-in-the-new-one")
  expect(window.problems.length === 0, "the window gives no errors", window.problems)
  window.close()
  spawnSync("taskkill", ["/PID", id])
  await until("no process to be left", () => runningApps() === "" && agents().length === 0, 20)
  console.log("OK  no Aivora process is left")
}

async function withoutTheAgent() {
  rmSync(AGENT, { recursive: true, maxRetries: 10, retryDelay: 200 })
  debugging.port += 1
  const window = await open()
  const { ok, refusal } = await window.run("window.aivora.listProviders()")
  expect(ok, "the providers answer once the agent that does not reply is gone", refusal)
  await pause(1000)
  await capture(window, "second-opening-of-the-new-one")
  await close(window)
}

async function explain() {
  const shown = await connect(undefined, 2).catch(() => undefined)
  if (shown !== undefined) {
    await capture(shown, "failure")
    const seen = await shown.run(`Promise.all([
      window.aivora.appUpdate(),
      [...document.querySelectorAll('[role$="dialog"]')].map((one) => one.innerText.slice(0, 400)),
      document.querySelector('[data-slot-name="sidebar"]')?.innerText,
    ])`)
    console.error(JSON.stringify([await label(shown), ...seen], null, 1))
  }
  console.error(`Processes: ${runningApps()}`)
  photograph("failure-desktop")
}

mkdirSync(EVIDENCE, { recursive: true })
try {
  await listen()
  install(packageOf(from), from)
  const clientId = await firstOpening()
  mode = "altered"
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
