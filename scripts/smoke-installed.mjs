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
const CLIENT = "Example bakery"
const FOREIGN_CLIENT = "Example foreign client"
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
  const client = { id: "foreign", name: FOREIGN_CLIENT, initials: "FC", color: "#112233" }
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
    "the installed package only knows the official address",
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
  const requests = join(tmpdir(), "network.json")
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
      GH_TOKEN: "invented",
      GITHUB_TOKEN: "invented",
    },
  })
  const { status, message } = await window.run(`window.aivora.changeAppUpdate("check")`)
  console.log(`    the search ends in ${status}: ${message}`)
  await close(window)
  trap.close()
  for (const path of planted) rmSync(path)
  const asked = readFileSync(requests, "utf8")
  expect(
    asked.includes(`"url":"https://github.com/${GITHUB_REPOSITORY}/releases.atom"`),
    "the app asks at the official address",
  )
  expect(visits === 0, "no variable, argument or file changes that address", visits)
}

async function firstOpening() {
  const window = await open(OPENING)
  const health = await window.run(`window.aivora.getBackendConfig().then(({ baseUrl, token }) =>
    fetch(baseUrl + "/healthz", { headers: { authorization: "Bearer " + token } })
  ).then(async (answer) => [answer.status, await answer.text()])`)
  expect(health.join() === "200,pong", "the backend answers the installed window", health)
  expect((await window.run("location.origin")) === ORIGIN, "the interface uses its own origin")
  expect(await window.run("isSecureContext && typeof require === 'undefined'"), "secure window")

  const stored = await window.run(`Promise.all([
    window.aivora.listClients().then((answer) => answer.clients),
    window.aivora.listLotes().then((answer) => answer.lotes),
    window.aivora.listTasks().then((answer) => answer.tasks),
    window.aivora.listPublications().then((answer) => answer.publications),
    window.aivora.listVault().then((answer) => answer.vault.entries),
  ])`)
  expect(
    stored.every((list) => Array.isArray(list) && list.length === 0),
    "the first opening is empty",
    stored,
  )
  const shown = await window.run("document.body.innerText")
  expect(!shown.includes(FOREIGN_CLIENT), "nothing from the Electron folder appears")
  await capture(window, "first-opening")
  writeFileSync(join(EVIDENCE, "first-opening.txt"), shown)

  const media = (kind) =>
    window.run(`navigator.mediaDevices.getUserMedia({ ${kind}: true }).then(
      (stream) => { for (const track of stream.getTracks()) track.stop(); return "allowed" },
      (error) => error.name,
    )`)
  expect((await media("audio")) === "allowed", "the microphone is allowed")
  expect((await media("video")) === "NotAllowedError", "the camera is still forbidden")
  expect((await window.run("Notification.permission")) === "granted", "notifications allowed")
  const worker = await window.run(`(async () => {
    const code = await (await fetch(document.querySelector("script[src]").src)).text()
    const file = /document-worker[\\w-]*\\.js/.exec(code)?.[0]
    if (file === undefined) return "it is not in the code"
    const worker = new Worker("/assets/" + file, { type: "module" })
    const failure = await new Promise((done) => {
      worker.onerror = () => done("it does not start")
      setTimeout(() => done(""), 1000)
    })
    worker.terminate()
    return failure
  })()`)
  expect(worker === "", "the document reader starts", worker)

  const saved = await window.run(`window.aivora.saveClient(
    { name: ${JSON.stringify(CLIENT)}, initials: "EB", color: "#112233", brandNotes: "" })`)
  expect(saved.ok, "a client is created", saved)
  expect(existsSync(join(DATA, "aivora.db")), "aivora.db exists")
  const secret = await window.run(`window.aivora.changeVault(
    { kind: "create", name: "Example key", purpose: "other", value: "invented-value" })`)
  expect(secret.ok, "the vault keeps a key", secret)
  await window.run(`localStorage.setItem("example", "kept")`)
  expect(window.problems.length === 0, "the window gives no errors", window.problems)

  const second = spawnSync(APP, [], { timeout: 20_000 })
  expect(second.status === 0, "a second copy closes by itself", second.status)
  const pages = await (await fetch(`http://127.0.0.1:${debugging.port}/json/list`)).json()
  expect(pages.filter(({ type }) => type === "page").length === 1, "there is only one window")

  await close(window)
}

async function reopening(name) {
  const window = await open(OPENING)
  const { clients } = await window.run("window.aivora.listClients()")
  expect(clients.length === 1 && clients[0].name === CLIENT, `${name}: the client is still there`)
  const { vault } = await window.run("window.aivora.listVault()")
  expect(
    vault.entries.length === 1 && vault.entries[0].state === "unchecked",
    `${name}: the vault can be decrypted`,
    vault,
  )
  expect(
    (await window.run(`localStorage.getItem("example")`)) === "kept",
    `${name}: what the window stored is still there`,
  )
  expect(window.problems.length === 0, `${name}: the window gives no errors`, window.problems)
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
  expect(stdout === "true", "the video engine can use the executable as Node", stdout)
}

async function uninstall() {
  const kept = contents(DATA)
  spawnSync(UNINSTALLER, ["/S"])
  await until("the uninstall to finish", () => ![APP, UNINSTALLER, ...SHORTCUTS].some(existsSync))
  expect(contents(DATA) === kept, "uninstalling keeps the data")
}

mkdirSync(EVIDENCE, { recursive: true })
try {
  plantForeignData()
  const foreign = contents(FOREIGN)
  install(installer, version)
  await firstOpening()
  await reopening("second-opening")
  await officialAddress()
  runsAsNode()

  readFileSync(join(FOREIGN, "clients.json"))
  await pause(1000)
  const readers = readersOfForeignData()
  expect(readers.includes("node.exe"), "the Windows audit sees who reads the folder", readers)
  expect(!/aivora/i.test(readers), "Aivora has not read the Electron folder", readers)
  expect(contents(FOREIGN) === foreign, "the Electron folder has not changed")

  await uninstall()
} catch (error) {
  reportFailure(error)
}
