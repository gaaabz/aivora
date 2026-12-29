import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, relative, resolve } from "node:path"

const { APPDATA = "", LOCALAPPDATA = "", SystemRoot, USERPROFILE = "" } = process.env
export const debugging = { port: 9333 }
export const ORIGIN = "aivora://app"
const INSTALLED = join(LOCALAPPDATA, "Programs", "aivora")
export const APP = join(INSTALLED, "Aivora.exe")
export const UNINSTALLER = join(INSTALLED, "Uninstall Aivora.exe")
export const DATA = join(APPDATA, "Aivora")
export const EVIDENCE = resolve("evidence")
export const SHORTCUTS = [
  join(USERPROFILE, "Desktop", "Aivora.lnk"),
  join(APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", "Aivora.lnk"),
]
export const debuggingArgs = () => [
  `--remote-debugging-port=${debugging.port}`,
  "--remote-allow-origins=*",
]
let app

export const pause = (ms) => new Promise((done) => setTimeout(done, ms))

export function expect(condition, what, seen) {
  if (!condition) throw new Error(`${what}${seen === undefined ? "" : `: ${JSON.stringify(seen)}`}`)
  console.log(`OK  ${what}`)
}

export async function until(what, check, seconds = 60) {
  const deadline = Date.now() + seconds * 1000
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await pause(200)
  }
  throw new Error(`Se acabó el tiempo esperando: ${what}`)
}

export function powershell(script) {
  const command = `$ErrorActionPreference = "Stop"; $ProgressPreference = "SilentlyContinue"; ${script}`
  const encoded = Buffer.from(command, "utf16le").toString("base64")
  const env = Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH")
  return execFileSync("powershell.exe", ["-NoProfile", "-EncodedCommand", encoded], {
    encoding: "utf8",
    env: Object.fromEntries(env),
  }).trim()
}

export function contents(folder) {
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

export function runningApps(which = `$_.ExecutablePath -like "*\\Aivora\\*"`) {
  return powershell(
    `Get-CimInstance Win32_Process | Where-Object { ${which} } | ForEach-Object { "$($_.ProcessId) $($_.CreationDate.ToString('o')) $($_.ExecutablePath)" }`,
  )
}

export async function connect(
  matches = ({ type, url }) => type === "page" && url.startsWith(ORIGIN),
  seconds = 60,
) {
  const page = await until(
    "la ventana de la app",
    async () => {
      const pages = await fetch(`http://127.0.0.1:${debugging.port}/json/list`).then(
        (answer) => answer.json(),
        () => [],
      )
      return pages.find(matches)
    },
    seconds,
  )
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

export async function open({ args = [], env = {} } = {}) {
  const inherited = Object.entries(process.env).filter(
    ([name]) => !["PATH", "PSMODULEPATH"].includes(name.toUpperCase()),
  )
  const child = spawn(APP, [...debuggingArgs(), ...args], {
    cwd: tmpdir(),
    env: {
      ...Object.fromEntries(inherited),
      PATH: `${SystemRoot}\\System32;${SystemRoot}`,
      ...env,
    },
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
  await until("la interfaz", () => window.run("document.querySelector('#root')?.innerText !== ''"))
  await window.call("Page.reload")
  await until("la interfaz recargada", () =>
    window
      .run("document.readyState === 'complete' && document.querySelector('#root').innerText !== ''")
      .catch(() => false),
  )
  return window
}

export function running() {
  return app
}

export function reportFailure(error) {
  console.error(`FALLO  ${error.message}`)
  if (app !== undefined) {
    console.error(app.output.slice(-6000))
    spawnSync("taskkill", ["/PID", String(app.child.pid), "/T", "/F"])
  }
  process.exitCode = 1
}

export async function close(window) {
  window.close()
  const started = Date.now()
  const gone = new Promise((done) => app.child.once("exit", done))
  spawnSync("taskkill", ["/PID", String(app.child.pid)])
  const code = await Promise.race([gone, pause(20_000).then(() => "sigue abierta")])
  expect(code === 0, "la app se cierra sola con la orden normal de Windows", code)
  await until("que no quede ningún proceso", () => runningApps() === "", 15)
  console.log(`OK  no queda ningún proceso de Aivora (${Date.now() - started} ms)`)
}

export async function capture(window, name) {
  const { data } = await window.call("Page.captureScreenshot")
  writeFileSync(join(EVIDENCE, `${name}.png`), Buffer.from(data, "base64"))
}

export function install(installer, version) {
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
