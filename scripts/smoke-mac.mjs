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
      "the image links to Applications",
    )
    rmSync(INSTALLED, { recursive: true, force: true })
    command("ditto", join(mount, "Aivora.app"), INSTALLED)
  } finally {
    command("hdiutil", "detach", mount, "-force")
  }
  command("codesign", "--verify", "--deep", "--strict", INSTALLED)
  const { stderr } = spawnSync("codesign", ["-dv", INSTALLED], { encoding: "utf8" })
  expect(stderr.includes("Signature=adhoc"), "the signature is valid and ad-hoc", stderr)
  const architecture = process.arch === "x64" ? "x86_64" : process.arch
  const built = command("lipo", "-archs", PROGRAM)
  expect(built === architecture, `the program is for ${architecture}`, built)
  const plist = join(INSTALLED, "Contents/Info.plist")
  const shown = command("plutil", "-extract", "CFBundleShortVersionString", "raw", plist)
  expect(shown === version, `the installed version is ${version}`, shown)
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
  await until("the interface", () =>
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
  expect(result.exceptionDetails === undefined, "the close button of the window is pressed", result)
}

async function quit(window) {
  window.close()
  const gone = new Promise((done) => app.child.once("exit", done))
  app.child.kill("SIGTERM")
  const code = await Promise.race([gone, pause(20_000).then(() => "still open")])
  expect(code === 0, "the app quits cleanly", code)
  await until("no process to be left", () => spawnSync("pgrep", ["-f", INSTALLED]).status === 1, 15)
  console.log("OK  no Aivora process is left")
}

const visible = (window) => window.run("document.visibilityState === 'visible'")

async function installVideo(window, { supported, browser, ffmpeg, speech }) {
  expect(
    supported && browser.supported && ffmpeg.supported && !speech.supported,
    "images, videos and FFmpeg are offered, but not subtitles",
  )
  await window.run(`window.aivora.changeVideoSuite("install")`)
  const install = await until(
    "the installation of the video tools",
    async () => {
      const { status } = await window.run("window.aivora.videoStatus()")
      return status?.install.state === "installing" ? undefined : status?.install
    },
    300,
  )
  expect(install.state === "installed", "the app installs the video tools", install)
  const inside = (part, path) => {
    const suites = join(DATA, "suites", part)
    return join(suites, readdirSync(suites)[0], path)
  }
  for (const [program, option] of [
    [inside("browser", "browser/chrome-headless-shell"), "--version"],
    [inside("ffmpeg", "bin/ffmpeg"), "-version"],
    [inside("ffmpeg", "bin/ffprobe"), "-version"],
  ]) {
    const marks = command("xattr", program)
    expect(!marks.includes("com.apple.quarantine"), `${program} is not quarantined`, marks)
    const shown = execFileSync(program, [option], { encoding: "utf8", timeout: 60_000 }).trim()
    expect(/\d+\.\d+/.test(shown), "macOS allows opening it", shown.split("\n")[0])
  }
  const draw = `require(process.argv[1])({ create: { width: 8, height: 8, channels: 3, background: "red" } })
    .png().toBuffer().then((image) => console.log("bytes", image.length))`
  const drawn = execFileSync(PROGRAM, ["-e", draw, inside("video", "node_modules/sharp")], {
    encoding: "utf8",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    timeout: 60_000,
  })
  expect(/bytes \d+/.test(drawn), "the app loads the HyperFrames libraries", drawn)
}

async function firstOpening() {
  const window = await open()
  expect((await window.run("location.origin")) === ORIGIN, "the interface uses its own origin")
  const saved = await window.run(`window.aivora.saveClient(
    { name: ${JSON.stringify(CLIENT)}, initials: "PE", color: "#112233", brandNotes: "" })`)
  expect(saved.ok, "a client is created", saved)
  const secret = await window.run(`window.aivora.changeVault(
    { kind: "create", name: "Clave de ejemplo", purpose: "other", value: "valor-inventado" })`)
  expect(secret.ok, "the vault keeps a key with the keychain", secret)
  const video = await window.run("window.aivora.videoStatus()")
  expect(video.ok, "the video status answers", video)
  await installVideo(window, video.status)
  const update = await window.run(`window.aivora.changeAppUpdate("check")`)
  expect(
    ["up-to-date", "available"].includes(update.status) && update.opensDownloadPage,
    "the search for versions answers and only opens the page",
    update,
  )
  await capture(window, "first-opening")

  await pressCloseButton()
  await until("the window to hide", async () => !(await visible(window)))
  expect(app.child.exitCode === null, "after closing the window, the app stays in the Dock")
  command("open", "-a", INSTALLED)
  await until("the window to come back", () => visible(window))
  console.log("OK  opening it from the Dock brings the window back")
  expect(window.problems.length === 0, "the window gives no errors", window.problems)
  await quit(window)
}

async function reopening(name) {
  const window = await open()
  const { clients } = await window.run("window.aivora.listClients()")
  expect(clients.length === 1 && clients[0].name === CLIENT, `${name}: the client is still there`)
  const { vault } = await window.run("window.aivora.listVault()")
  expect(
    vault.entries.length === 1 && vault.entries[0].state === "unchecked",
    `${name}: the vault can be decrypted`,
    vault,
  )
  await capture(window, name)
  await quit(window)
}

mkdirSync(EVIDENCE, { recursive: true })
try {
  install()
  expect(!existsSync(DATA), "installing creates no data")
  await firstOpening()
  await reopening("second-opening")
  install()
  await reopening("replaced")
} catch (error) {
  console.error(`FAIL  ${error.message}`)
  if (app !== undefined) {
    console.error(app.output.slice(-6000))
    app.child.kill("SIGKILL")
  }
  process.exitCode = 1
}
