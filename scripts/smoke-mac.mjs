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
  const reason = command("plutil", "-extract", "NSMicrophoneUsageDescription", "raw", plist)
  expect(
    reason.startsWith("Aivora usa el micrófono"),
    "macOS can say why it wants to listen",
    reason,
  )
  const allowed = command("codesign", "-d", "--entitlements", "-", "--xml", INSTALLED)
  expect(allowed.includes("com.apple.security.device.audio-input"), "the signature lets it ask")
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

async function installVideo(window, { supported, browser, ffmpeg, speech }) {
  expect(
    supported && browser.supported && ffmpeg.supported && speech.supported,
    "the images, the videos, FFmpeg and the speech engine are offered",
  )
  for (const [action, partOf] of [
    ["install", (status) => status],
    ["install_speech", (status) => status.speech],
  ]) {
    await window.run(`window.aivora.changeVideoSuite("${action}")`)
    const install = await until(
      `the end of ${action}`,
      async () => {
        const { status } = await window.run("window.aivora.videoStatus()")
        const found = status && partOf(status).install
        return found?.state === "installing" ? undefined : found
      },
      300,
    )
    expect(install.state === "installed", `the app finishes ${action}`, install)
  }
  const inside = (part, path) => {
    const suites = join(DATA, "suites", part)
    return join(suites, readdirSync(suites)[0], path)
  }
  for (const [program, option] of [
    [inside("browser", "browser/chrome-headless-shell"), "--version"],
    [inside("ffmpeg", "bin/ffmpeg"), "-version"],
    [inside("ffmpeg", "bin/ffprobe"), "-version"],
    [inside("speech", "whisper-cli"), "--version"],
  ]) {
    const marks = command("xattr", program)
    expect(!marks.includes("com.apple.quarantine"), `${program} no queda en cuarentena`, marks)
    const shown = execFileSync(program, [option], { encoding: "utf8", timeout: 60_000 }).trim()
    expect(/\d+\.\d+/.test(shown), "macOS permite abrirlo", shown.split("\n")[0])
  }
  const draw = `require(process.argv[1])({ create: { width: 8, height: 8, channels: 3, background: "red" } })
    .png().toBuffer().then((image) => console.log("bytes", image.length))`
  const drawn = execFileSync(PROGRAM, ["-e", draw, inside("video", "node_modules/sharp")], {
    encoding: "utf8",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    timeout: 60_000,
  })
  expect(/bytes \d+/.test(drawn), "la app carga las bibliotecas de HyperFrames", drawn)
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
  expect(video.ok, "el estado del vídeo responde", video)
  await installVideo(window, video.status)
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
