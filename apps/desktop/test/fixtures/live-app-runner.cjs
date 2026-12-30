const { mkdirSync } = require("node:fs")
const { createRequire } = require("node:module")
const { join } = require("node:path")
const electron = require("electron")

const { app, dialog, shell, BrowserWindow } = electron
const { AIVORA_LIVE_USERDATA, AIVORA_LIVE_MAIN, AIVORA_LIVE_FOREIGN } = process.env
if (!AIVORA_LIVE_USERDATA || !AIVORA_LIVE_MAIN || !AIVORA_LIVE_FOREIGN) app.exit(2)
app.setPath("userData", AIVORA_LIVE_USERDATA)
const documents = join(AIVORA_LIVE_USERDATA, "..", "documents")
mkdirSync(documents, { recursive: true })
app.setPath("documents", documents)

const opened = []
const dialogs = []
const messages = []
const backends = []
shell.openExternal = async (url) => {
  opened.push(url)
}
dialog.showMessageBox = async (_window, options) => {
  dialogs.push(options.message)
  return { response: 0 }
}

const write = process.stdout.write.bind(process.stdout)
process.stdout.write = (chunk, ...rest) => {
  const ready = /backend ready on 127\.0\.0\.1:(\d+) \(pid (\d+)\)/.exec(String(chunk))
  if (ready !== null) backends.push({ port: Number(ready[1]), pid: Number(ready[2]) })
  return write(chunk, ...rest)
}
app.on("web-contents-created", (_event, contents) => {
  contents.on("console-message", (event) => messages.push(event.message))
})

async function until(what, check) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`timed out waiting for ${what}`)
}

async function drive() {
  if (shell.openExternal.name !== "" && !String(shell.openExternal).includes("opened.push")) {
    throw new Error("the system browser is not stubbed")
  }
  await app.whenReady()
  const window = await until("the window", () => BrowserWindow.getAllWindows()[0])
  const run = (code) => window.webContents.executeJavaScript(code, true)
  const seen = `document.body.innerText.split("seeded-answer").length - 1`
  const asked = `document.body.innerText.split("seeded-question").length - 1`
  await until(
    "the conversation",
    async () => !window.webContents.isLoading() && (await run(seen)) > 0,
  )
  const before = { seen: await run(seen), asked: await run(asked) }

  const page = await run(`(async () => {
    const foreign = ${JSON.stringify(AIVORA_LIVE_FOREIGN)}
    const probe = async (work) => { try { await work(); return "allowed" } catch { return "blocked" } }
    const image = (src) => new Promise((resolve, reject) => {
      const element = new Image()
      element.onload = resolve
      element.onerror = reject
      element.src = src
    })
    const config = await window.aivora.getBackendConfig()
    const styled = getComputedStyle(document.body)
    return {
      foreignFetch: await probe(() => fetch(foreign + "/fetch", { mode: "no-cors" })),
      foreignImage: await probe(() => image(foreign + "/image.png")),
      foreignSocket: await probe(() => { new WebSocket(foreign.replace("http", "ws") + "/socket") }),
      localImage: await probe(() => image("data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==")),
      evaluated: await probe(() => new Function("return 1")()),
      backend: (await fetch(config.baseUrl + "/healthz", { headers: { authorization: "Bearer " + config.token } })).status,
      markdownImages: document.querySelectorAll("[data-streamdown^=image]").length,
      margin: styled.margin,
    }
  })()`)

  await run(`document.querySelector("[data-streamdown=link]").click()`)
  await until("the link question", () =>
    run(`document.querySelector("[data-streamdown=link-safety-modal]") !== null`),
  )
  await run(
    `[...document.querySelectorAll("[data-streamdown=link-safety-modal] button")].at(-1).click()`,
  )
  await until("the link", () => opened.length > 0)
  await run(
    `for (const url of ["file:///C:/Windows/win.ini", "mailto:a@example.com", "javascript:1", "about:blank"]) window.open(url)`,
  )

  const config = () => run("window.aivora.getBackendConfig()")
  const saveClient = (name) =>
    run(
      `window.aivora.saveClient({ name: "${name}", initials: "C", color: "#112233", brandNotes: "" })`,
    )
  const createLote = (clientId, text) =>
    run(
      `window.aivora.changeLote({ kind: "create", clientId: "${clientId}", pieces: [{ network: "instagram", format: "post", text: "${text}", hashtags: [], media: [] }] })`,
    )
  const listLotes = () => run("window.aivora.listLotes()")
  const savedBefore = await saveClient("before")
  const clientId = savedBefore.clients[0].id
  const lotesBefore = [await createLote(clientId, "before"), await listLotes()]
  const first = await config()
  process.kill(backends[0].pid)
  await until("a second backend", () => backends.length === 2)
  await until("the conversation after the restart", async () => {
    const status = await run(`(async () => {
      const { baseUrl, token } = await window.aivora.getBackendConfig()
      return (await fetch(baseUrl + "/healthz", { headers: { authorization: "Bearer " + token } })).status
    })()`)
    return (
      status === 200 && !(await run(`document.body.innerText.includes("without a session end")`))
    )
  })
  await new Promise((resolve) => setTimeout(resolve, 500))
  const second = await config()
  const after = { seen: await run(seen), asked: await run(asked) }
  const listed = await run("window.aivora.listClients()")
  const savedAfter = await saveClient("after")
  const lotesAfter = [await listLotes(), await createLote(clientId, "after"), await listLotes()]
  const live = await run(`window.aivora.session.interrupt()`)

  for (let deaths = 1; dialogs.length === 0; deaths += 1) {
    const count = backends.length
    process.kill(backends.at(-1).pid)
    await until("a restart or the notice", () => backends.length > count || dialogs.length > 0)
    if (deaths > 5) throw new Error("the restarts have no limit")
  }
  const atNotice = backends.length
  await until("the retried backend", () => backends.length > 4)

  const alive = () =>
    run(`(async () => {
      const { baseUrl, token } = await window.aivora.getBackendConfig()
      return (await fetch(baseUrl + "/healthz", { headers: { authorization: "Bearer " + token } })).status
    })().catch(() => 0)`)
  await until("the retried backend to answer", async () => (await alive()) === 200)
  await run("window.aivora.changeBackgroundSettings({ keepInTray: true })")
  window.close()
  await until("the hidden window", () => window.isDestroyed() || !window.isVisible())
  const inTray = { destroyed: window.isDestroyed(), backend: await alive() }
  app.emit("second-instance")
  const reopened = window.isVisible()

  write(
    `[report] ${JSON.stringify({
      userData: app.getPath("userData"),
      before,
      after,
      page,
      opened,
      dialogs,
      atNotice,
      inTray,
      reopened,
      live,
      clients: [savedBefore, listed, savedAfter].map((outcome) =>
        outcome.ok ? outcome.clients.map(({ name }) => name).sort() : outcome.refusal.code,
      ),
      lotes: [...lotesBefore, ...lotesAfter].map((outcome) =>
        outcome.ok ? outcome.pieces.map(({ text }) => text) : outcome.refusal.code,
      ),
      windows: BrowserWindow.getAllWindows().length,
      renewed: first.token !== second.token && first.baseUrl !== second.baseUrl,
      pids: backends.map(({ pid }) => pid),
      violations: messages.filter((message) => /Content Security Policy/i.test(message)),
      connected: messages.some((message) => message.includes("[vite] connected")),
    })}\n`,
  )
  app.quit()
}

createRequire(__filename)(AIVORA_LIVE_MAIN)
drive().catch((error) => {
  process.stderr.write(`live-app-runner: ${error.stack}\n`)
  app.quit()
})
