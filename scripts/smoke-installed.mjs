import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, relative, resolve } from "node:path"

const [installer, version] = process.argv.slice(2).map((arg) => arg.trim())
const { APPDATA, LOCALAPPDATA, SystemRoot, USERPROFILE } = process.env
const PORT = 9333
const ORIGIN = "aivora://app"
const INSTALLED = join(LOCALAPPDATA, "Programs", "aivora")
const APP = join(INSTALLED, "Aivora.exe")
const UNINSTALLER = join(INSTALLED, "Uninstall Aivora.exe")
const DATA = join(APPDATA, "Aivora")
const FOREIGN = join(APPDATA, "Electron")
const EVIDENCE = resolve("evidence")
const SHORTCUTS = [
  join(USERPROFILE, "Desktop", "Aivora.lnk"),
  join(APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", "Aivora.lnk"),
]
const CLIENT = "Panadería de ejemplo"
const FOREIGN_CLIENT = "Cliente ajeno de ejemplo"
let app

const pause = (ms) => new Promise((done) => setTimeout(done, ms))

function expect(condition, what, seen) {
  if (!condition) throw new Error(`${what}${seen === undefined ? "" : `: ${JSON.stringify(seen)}`}`)
  console.log(`OK  ${what}`)
}

async function until(what, check, seconds = 60) {
  const deadline = Date.now() + seconds * 1000
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await pause(200)
  }
  throw new Error(`Se acabó el tiempo esperando: ${what}`)
}

function powershell(script) {
  const command = `$ErrorActionPreference = "Stop"; $ProgressPreference = "SilentlyContinue"; ${script}`
  const encoded = Buffer.from(command, "utf16le").toString("base64")
  const env = Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH")
  return execFileSync("powershell.exe", ["-NoProfile", "-EncodedCommand", encoded], {
    encoding: "utf8",
    env: Object.fromEntries(env),
  }).trim()
}

function contents(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((path) => {
      const hash = createHash("sha256").update(readFileSync(path)).digest("hex")
      return `${relative(folder, path)} ${hash}`
    })
    .sort()
    .join("\n")
}

function runningApps() {
  return powershell(
    `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "*\\Aivora\\*" } | ForEach-Object { "$($_.ProcessId) $($_.ExecutablePath)" }`,
  )
}

function plantForeignData() {
  mkdirSync(FOREIGN, { recursive: true })
  powershell(`
    auditpol /set /subcategory:"{0CCE921D-69AE-11D9-BED3-505054503030}" /success:enable /failure:enable | Out-Null
    $everyone = [System.Security.Principal.SecurityIdentifier]"S-1-1-0"
    $rule = New-Object System.Security.AccessControl.FileSystemAuditRule($everyone, "Read", "ContainerInherit,ObjectInherit", "None", "Success,Failure")
    $acl = Get-Acl -Audit -LiteralPath "${FOREIGN}"
    $acl.AddAuditRule($rule)
    Set-Acl -LiteralPath "${FOREIGN}" -AclObject $acl
  `)
  const client = { id: "ajeno", name: FOREIGN_CLIENT, initials: "CA", color: "#112233" }
  writeFileSync(
    join(FOREIGN, "clients.json"),
    JSON.stringify({ version: 1, clients: [{ ...client, brandNotes: "" }] }),
  )
  writeFileSync(join(FOREIGN, "Local State"), "{}")
}

function readersOfForeignData() {
  return powershell(`
    Get-WinEvent -FilterHashtable @{ LogName = "Security"; Id = 4656, 4663 } | ForEach-Object {
      $data = @{}
      ([xml]$_.ToXml()).Event.EventData.Data | ForEach-Object { $data[$_.Name] = $_."#text" }
      if ($data.ObjectName -like "*\\Roaming\\Electron*") { $data.ProcessName }
    } | Sort-Object -Unique
  `)
}

async function connect() {
  const page = await until("la ventana de la app", async () => {
    if (app.child.exitCode !== null) throw new Error("La app se cerró al abrirla")
    const pages = await fetch(`http://127.0.0.1:${PORT}/json/list`).then(
      (answer) => answer.json(),
      () => [],
    )
    return pages.find(({ type, url }) => type === "page" && url.startsWith(ORIGIN))
  })
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((done, failed) => {
    socket.addEventListener("open", done, { once: true })
    socket.addEventListener("error", () => failed(new Error("No se pudo hablar con la ventana")), {
      once: true,
    })
  })
  const waiting = new Map()
  const problems = []
  let count = 0
  socket.addEventListener("message", ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data)
    if (id !== undefined) {
      const { done, failed } = waiting.get(id)
      waiting.delete(id)
      if (error === undefined) done(result)
      else failed(new Error(error.message))
    } else if (method === "Runtime.exceptionThrown") {
      problems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
    } else if (method === "Log.entryAdded" && params.entry.level === "error") {
      problems.push(`${params.entry.text} ${params.entry.url ?? ""}`)
    }
  })
  const call = (method, params = {}) =>
    new Promise((done, failed) => {
      count += 1
      waiting.set(count, { done, failed })
      socket.send(JSON.stringify({ id: count, method, params }))
    })
  const run = async (expression) => {
    const { result, exceptionDetails } = await call("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    })
    if (exceptionDetails !== undefined) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    }
    return result.value
  }
  await call("Runtime.enable")
  await call("Log.enable")
  return { call, run, problems, close: () => socket.close() }
}

async function open() {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PATH"),
  )
  const child = spawn(
    APP,
    [
      `--remote-debugging-port=${PORT}`,
      "--remote-allow-origins=*",
      "--use-fake-device-for-media-stream",
    ],
    {
      cwd: tmpdir(),
      env: {
        ...env,
        PATH: `${SystemRoot}\\System32;${SystemRoot}`,
        AIVORA_RENDERER_URL: "http://127.0.0.1:9/",
        AIVORA_DATA_DIR: FOREIGN,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
  app = { child, output: "" }
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8")
    stream.on("data", (chunk) => {
      app.output += chunk
    })
  }
  const window = await connect()
  await until("la interfaz", () => window.run("document.querySelector('#root')?.innerText !== ''"))
  await window.call("Page.reload")
  await until("la interfaz recargada", () =>
    window
      .run("document.readyState === 'complete' && document.querySelector('#root').innerText !== ''")
      .catch(() => false),
  )
  return window
}

async function close(window) {
  window.close()
  const started = Date.now()
  const gone = new Promise((done) => app.child.once("exit", done))
  spawnSync("taskkill", ["/PID", String(app.child.pid)])
  const code = await Promise.race([gone, pause(20_000).then(() => "sigue abierta")])
  expect(code === 0, "la app se cierra sola con la orden normal de Windows", code)
  await until("que no quede ningún proceso", () => runningApps() === "", 15)
  console.log(`OK  no queda ningún proceso de Aivora (${Date.now() - started} ms)`)
}

async function firstOpening() {
  const window = await open()
  const health = await window.run(`window.aivora.getBackendConfig().then(({ baseUrl, token }) =>
    fetch(baseUrl + "/healthz", { headers: { authorization: "Bearer " + token } })
  ).then(async (answer) => [answer.status, await answer.text()])`)
  expect(health.join() === "200,pong", "el backend responde a la ventana instalada", health)
  expect((await window.run("location.origin")) === ORIGIN, "la interfaz usa su propio origen")
  expect(await window.run("isSecureContext && typeof require === 'undefined'"), "ventana segura")

  const stored = await window.run(`Promise.all([
    window.aivora.listClients().then((answer) => answer.clients),
    window.aivora.listLotes().then((answer) => answer.lotes),
    window.aivora.listTasks().then((answer) => answer.tasks),
    window.aivora.listPublications().then((answer) => answer.publications),
    window.aivora.listVault().then((answer) => answer.vault.entries),
  ])`)
  expect(
    stored.every((list) => Array.isArray(list) && list.length === 0),
    "la primera apertura está vacía",
    stored,
  )
  const shown = await window.run("document.body.innerText")
  expect(!shown.includes(FOREIGN_CLIENT), "no aparece nada de la carpeta Electron")
  await capture(window, "primera-apertura")
  writeFileSync(join(EVIDENCE, "primera-apertura.txt"), shown)

  const media = (kind) =>
    window.run(`navigator.mediaDevices.getUserMedia({ ${kind}: true }).then(
      (stream) => { for (const track of stream.getTracks()) track.stop(); return "permitido" },
      (error) => error.name,
    )`)
  expect((await media("audio")) === "permitido", "el micrófono está permitido")
  expect((await media("video")) === "NotAllowedError", "la cámara sigue prohibida")
  expect((await window.run("Notification.permission")) === "granted", "avisos permitidos")
  const worker = await window.run(`(async () => {
    const code = await (await fetch(document.querySelector("script[src]").src)).text()
    const file = /document-worker[\\w-]*\\.js/.exec(code)?.[0]
    if (file === undefined) return "no aparece en el código"
    const worker = new Worker("/assets/" + file, { type: "module" })
    const failure = await new Promise((done) => {
      worker.onerror = () => done("no arranca")
      setTimeout(() => done(""), 1000)
    })
    worker.terminate()
    return failure
  })()`)
  expect(worker === "", "el lector de documentos arranca", worker)

  const saved = await window.run(`window.aivora.saveClient(
    { name: ${JSON.stringify(CLIENT)}, initials: "PE", color: "#112233", brandNotes: "" })`)
  expect(saved.ok, "se crea un cliente", saved)
  expect(existsSync(join(DATA, "aivora.db")), "existe aivora.db")
  const secret = await window.run(`window.aivora.changeVault(
    { kind: "create", name: "Clave de ejemplo", purpose: "other", value: "valor-inventado" })`)
  expect(secret.ok, "la bóveda guarda una clave", secret)
  await window.run(`localStorage.setItem("ejemplo", "sigue")`)
  expect(window.problems.length === 0, "la ventana no da errores", window.problems)

  const second = spawnSync(APP, [], { timeout: 20_000 })
  expect(second.status === 0, "una segunda copia se cierra sola", second.status)
  const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
  expect(pages.filter(({ type }) => type === "page").length === 1, "solo hay una ventana")

  await close(window)
}

async function reopening(name) {
  const window = await open()
  const { clients } = await window.run("window.aivora.listClients()")
  expect(clients.length === 1 && clients[0].name === CLIENT, `${name}: el cliente sigue ahí`)
  const { vault } = await window.run("window.aivora.listVault()")
  expect(
    vault.entries.length === 1 && vault.entries[0].state === "unchecked",
    `${name}: la bóveda se puede descifrar`,
    vault,
  )
  expect(
    (await window.run(`localStorage.getItem("ejemplo")`)) === "sigue",
    `${name}: lo guardado en la ventana sigue ahí`,
  )
  expect(window.problems.length === 0, `${name}: la ventana no da errores`, window.problems)
  await capture(window, name)
  await close(window)
}

async function capture(window, name) {
  const { data } = await window.call("Page.captureScreenshot")
  writeFileSync(join(EVIDENCE, `${name}.png`), Buffer.from(data, "base64"))
}

function install() {
  const manifest = readFileSync(installer).toString("latin1")
  expect(
    manifest.includes('level="asInvoker"') &&
      !/requireAdministrator|highestAvailable/.test(manifest),
    "el instalador no pide administrador",
  )
  expect(spawnSync(installer, ["/S"]).status === 0, "se instala en silencio")
  for (const path of [APP, UNINSTALLER, ...SHORTCUTS]) {
    expect(existsSync(path), `existe ${basename(path)}`)
  }
  const product = powershell(`(Get-Item -LiteralPath "${APP}").VersionInfo.ProductVersion`)
  expect(product.startsWith(version), `la versión instalada es ${version}`, product)
  expect(!existsSync(DATA), "instalar no crea datos")
}

function runsAsNode() {
  const guard = join(tmpdir(), "guard.cjs")
  const program = join(tmpdir(), "program.cjs")
  writeFileSync(guard, "globalThis.guarded = true")
  writeFileSync(program, "process.stdout.write(String(globalThis.guarded))")
  const { stdout } = spawnSync(APP, [program], {
    encoding: "utf8",
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      NODE_OPTIONS: `--require "${guard.replaceAll("\\", "/")}"`,
    },
  })
  expect(stdout === "true", "el motor de vídeo puede usar el ejecutable como Node", stdout)
}

async function uninstall() {
  const kept = contents(DATA)
  spawnSync(UNINSTALLER, ["/S"])
  await until("que se desinstale", () => ![APP, UNINSTALLER, ...SHORTCUTS].some(existsSync))
  expect(contents(DATA) === kept, "desinstalar conserva los datos")
}

mkdirSync(EVIDENCE, { recursive: true })
try {
  plantForeignData()
  const foreign = contents(FOREIGN)
  install()
  await firstOpening()
  await reopening("segunda-apertura")
  runsAsNode()

  readFileSync(join(FOREIGN, "clients.json"))
  await pause(1000)
  const readers = readersOfForeignData()
  expect(readers.includes("node.exe"), "la auditoría de Windows ve quién lee la carpeta", readers)
  expect(!/aivora/i.test(readers), "Aivora no ha leído la carpeta Electron", readers)
  expect(contents(FOREIGN) === foreign, "la carpeta Electron no ha cambiado")

  await uninstall()
} catch (error) {
  console.error(`FALLO  ${error.message}`)
  if (app !== undefined) {
    console.error(app.output.slice(-6000))
    spawnSync("taskkill", ["/PID", String(app.child.pid), "/T", "/F"])
  }
  process.exitCode = 1
}
