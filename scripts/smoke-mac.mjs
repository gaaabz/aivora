import { execFileSync, spawn, spawnSync } from "node:child_process"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import {
  capture,
  connect,
  debuggingArgs,
  EVIDENCE,
  expect,
  ORIGIN,
  pause,
  until,
} from "./lib/installed-app.mjs"

const [image, version] = process.argv.slice(2)
const INSTALLED = "/Applications/Aivora.app"
const PROGRAM = join(INSTALLED, "Contents/MacOS/Aivora")
const DATA = join(homedir(), "Library/Application Support/Aivora")
const INSPECTOR = "127.0.0.1:9229"
const CLIENT = "Panadería de ejemplo"
let app

const command = (program, ...args) => execFileSync(program, args, { encoding: "utf8" }).trim()

function install() {
  const mount = mkdtempSync(join(tmpdir(), "aivora-dmg-"))
  command("hdiutil", "attach", image, "-nobrowse", "-readonly", "-mountpoint", mount)
  try {
    expect(
      lstatSync(join(mount, "Applications")).isSymbolicLink(),
      "la imagen enlaza a Aplicaciones",
    )
    rmSync(INSTALLED, { recursive: true, force: true })
    command("ditto", join(mount, "Aivora.app"), INSTALLED)
  } finally {
    command("hdiutil", "detach", mount, "-force")
  }
  command("codesign", "--verify", "--deep", "--strict", INSTALLED)
  const { stderr } = spawnSync("codesign", ["-dv", INSTALLED], { encoding: "utf8" })
  expect(stderr.includes("Signature=adhoc"), "la firma es válida y ad-hoc", stderr)
  const architecture = process.arch === "x64" ? "x86_64" : process.arch
  const built = command("lipo", "-archs", PROGRAM)
  expect(built === architecture, `el programa es para ${architecture}`, built)
  const plist = join(INSTALLED, "Contents/Info.plist")
  const shown = command("plutil", "-extract", "CFBundleShortVersionString", "raw", plist)
  expect(shown === version, `la versión instalada es ${version}`, shown)
}

async function open() {
  const child = spawn(PROGRAM, [...debuggingArgs(), `--inspect=${INSPECTOR}`], {
    cwd: tmpdir(),
    env: { ...process.env, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    stdio: ["ignore", "pipe", "pipe"],
  })
  app = { child, output: "" }
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8")
    stream.on("data", (chunk) => {
      app.output += chunk
    })
  }
  const window = await connect()
  await until("la interfaz", () =>
    window.run("Boolean(document.querySelector('#root')?.innerText)").catch(() => false),
  )
  return window
}

async function pressCloseButton() {
  const [target] = await (await fetch(`http://${INSPECTOR}/json/list`)).json()
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  const heard = (event) =>
    new Promise((done, failed) => {
      socket.addEventListener(event, done, { once: true })
      socket.addEventListener("error", failed, { once: true })
    })
  await heard("open")
  const answer = heard("message")
  const expression = `process.mainModule.require("electron").BrowserWindow.getAllWindows()[0].close()`
  socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression } }))
  const { result } = JSON.parse((await answer).data)
  socket.close()
  expect(result.exceptionDetails === undefined, "se pulsa cerrar en la ventana", result)
}

async function quit(window) {
  window.close()
  const gone = new Promise((done) => app.child.once("exit", done))
  app.child.kill("SIGTERM")
  const code = await Promise.race([gone, pause(20_000).then(() => "sigue abierta")])
  expect(code === 0, "la app sale en orden", code)
  await until(
    "que no quede ningún proceso",
    () => spawnSync("pgrep", ["-f", INSTALLED]).status === 1,
    15,
  )
  console.log("OK  no queda ningún proceso de Aivora")
}

const visible = (window) => window.run("document.visibilityState === 'visible'")

async function installBrowser(window, { browser, ffmpeg, speech }) {
  expect(
    browser.supported && !ffmpeg.supported && !speech.supported,
    "solo se ofrece el navegador de las imágenes diseñadas",
  )
  await window.run(`window.aivora.changeVideoSuite("install_browser")`)
  const install = await until(
    "la instalación del navegador",
    async () => {
      const { status } = await window.run("window.aivora.videoStatus()")
      return status?.browser.install.state === "installing" ? undefined : status?.browser.install
    },
    180,
  )
  expect(install.state === "installed", "la app instala el navegador", install)
  const suites = join(DATA, "suites/browser")
  const [folder] = readdirSync(suites)
  const program = join(suites, folder, "browser/chrome-headless-shell")
  const marks = command("xattr", program)
  expect(!marks.includes("com.apple.quarantine"), "el navegador no queda en cuarentena", marks)
  const shown = execFileSync(program, ["--version"], { encoding: "utf8", timeout: 60_000 }).trim()
  expect(/\d+\.\d+/.test(shown), "macOS permite abrir el navegador instalado", shown)
}

async function firstOpening() {
  const window = await open()
  expect((await window.run("location.origin")) === ORIGIN, "la interfaz usa su propio origen")
  const saved = await window.run(`window.aivora.saveClient(
    { name: ${JSON.stringify(CLIENT)}, initials: "PE", color: "#112233", brandNotes: "" })`)
  expect(saved.ok, "se crea un cliente", saved)
  const secret = await window.run(`window.aivora.changeVault(
    { kind: "create", name: "Clave de ejemplo", purpose: "other", value: "valor-inventado" })`)
  expect(secret.ok, "la bóveda guarda una clave con el llavero", secret)
  const video = await window.run("window.aivora.videoStatus()")
  expect(video.ok && !video.status.supported, "el vídeo se declara no disponible", video)
  await installBrowser(window, video.status)
  const update = await window.run(`window.aivora.changeAppUpdate("check")`)
  expect(
    ["up-to-date", "available"].includes(update.status) && update.opensDownloadPage,
    "la búsqueda de versiones responde y solo abre la página",
    update,
  )
  await capture(window, "primera-apertura")

  await pressCloseButton()
  await until("que la ventana se oculte", async () => !(await visible(window)))
  expect(app.child.exitCode === null, "al cerrar la ventana, la app sigue en el Dock")
  command("open", "-a", INSTALLED)
  await until("que la ventana vuelva", () => visible(window))
  console.log("OK  abrirla desde el Dock devuelve la ventana")
  expect(window.problems.length === 0, "la ventana no da errores", window.problems)
  await quit(window)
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
  await capture(window, name)
  await quit(window)
}

mkdirSync(EVIDENCE, { recursive: true })
try {
  install()
  expect(!existsSync(DATA), "instalar no crea datos")
  await firstOpening()
  await reopening("segunda-apertura")
  install()
  await reopening("reemplazada")
} catch (error) {
  console.error(`FALLO  ${error.message}`)
  if (app !== undefined) {
    console.error(app.output.slice(-6000))
    app.child.kill("SIGKILL")
  }
  process.exitCode = 1
}
