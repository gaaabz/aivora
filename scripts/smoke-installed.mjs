import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  APP,
  capture,
  close,
  contents,
  DATA,
  debugging,
  EVIDENCE,
  expect,
  install,
  ORIGIN,
  open,
  pause,
  powershell,
  reportFailure,
  SHORTCUTS,
  UNINSTALLER,
  until,
} from "./lib/installed-app.mjs"

const [installer, version] = process.argv.slice(2).map((arg) => arg.trim())
const { APPDATA, GITHUB_REPOSITORY } = process.env
const FOREIGN = join(APPDATA, "Electron")
const CLIENT = "Panadería de ejemplo"
const FOREIGN_CLIENT = "Cliente ajeno de ejemplo"
const OPENING = {
  args: ["--use-fake-device-for-media-stream"],
  env: { AIVORA_RENDERER_URL: "http://127.0.0.1:9/", AIVORA_DATA_DIR: FOREIGN },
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

async function officialAddress() {
  const source = readFileSync(join(dirname(APP), "resources", "app-update.yml"), "utf8")
  const [owner, repo] = GITHUB_REPOSITORY.split("/")
  expect(
    source.trim().split("\n").sort().join() ===
      `owner: ${owner},provider: github,repo: ${repo},updaterCacheDirName: aivora-updater`,
    "el paquete instalado solo conoce la dirección oficial",
    source,
  )

  let visits = 0
  const trap = createServer((socket) => {
    visits += 1
    socket.destroy()
  })
  await new Promise((done) => trap.listen(0, "127.0.0.1", done))
  const host = `127.0.0.1:${trap.address().port}`
  const elsewhere = `http://${host}/`
  const config = `provider: generic\nurl: ${elsewhere}\nupdaterCacheDirName: aivora-updater\n`
  const planted = ["app-update.yml", "dev-app-update.yml"].map((name) => join(DATA, name))
  for (const path of planted) writeFileSync(path, config)
  const requests = join(tmpdir(), "red.json")
  const window = await open({
    args: [
      `--update-url=${elsewhere}`,
      `--feed-url=${elsewhere}`,
      `--host-resolver-rules=MAP * ${host}`,
      `--host-rules=MAP * ${host}`,
      "--ignore-certificate-errors",
      `--log-net-log=${requests}`,
    ],
    env: {
      AIVORA_UPDATE_URL: elsewhere,
      ELECTRON_UPDATER_URL: elsewhere,
      UPDATE_URL: elsewhere,
      GITHUB_SERVER_URL: elsewhere,
      GH_HOST: host,
      GH_TOKEN: "inventado",
      GITHUB_TOKEN: "inventado",
    },
  })
  const { status, message } = await window.run(`window.aivora.changeAppUpdate("check")`)
  console.log(`    la búsqueda termina en ${status}: ${message}`)
  await close(window)
  trap.close()
  for (const path of planted) rmSync(path)
  const asked = readFileSync(requests, "utf8")
  expect(
    asked.includes(`"url":"https://github.com/${GITHUB_REPOSITORY}/releases.atom"`),
    "la aplicación pregunta en la dirección oficial",
  )
  expect(visits === 0, "ni variables, ni argumentos, ni archivos cambian esa dirección", visits)
}

async function firstOpening() {
  const window = await open(OPENING)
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
  const pages = await (await fetch(`http://127.0.0.1:${debugging.port}/json/list`)).json()
  expect(pages.filter(({ type }) => type === "page").length === 1, "solo hay una ventana")

  await close(window)
}

async function reopening(name) {
  const window = await open(OPENING)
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
  install(installer, version)
  await firstOpening()
  await reopening("segunda-apertura")
  await officialAddress()
  runsAsNode()

  readFileSync(join(FOREIGN, "clients.json"))
  await pause(1000)
  const readers = readersOfForeignData()
  expect(readers.includes("node.exe"), "la auditoría de Windows ve quién lee la carpeta", readers)
  expect(!/aivora/i.test(readers), "Aivora no ha leído la carpeta Electron", readers)
  expect(contents(FOREIGN) === foreign, "la carpeta Electron no ha cambiado")

  await uninstall()
} catch (error) {
  reportFailure(error)
}
