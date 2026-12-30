const electron = require("electron")

const { app, BrowserWindow, session } = electron
const {
  AIVORA_PHONE_USERDATA,
  AIVORA_PHONE_ADDRESS,
  AIVORA_PHONE_PORT,
  AIVORA_PHONE_CODE,
  AIVORA_PHONE_CLIENT,
} = process.env
app.setPath("userData", AIVORA_PHONE_USERDATA)

const FORWARDED = [
  "accept",
  "authorization",
  "content-type",
  "idempotency-key",
  "last-event-id",
  "range",
]
const WIDTH = 360
const HEIGHT = 740
const KEYBOARD = 330
const WIDE = 1440
let pcIsOn = true

async function toPc(request) {
  if (!pcIsOn) return Response.error()
  const url = new URL(request.url)
  const headers = new Headers()
  for (const name of FORWARDED) {
    const value = request.headers.get(name)
    if (value !== null) headers.set(name, value)
  }
  const reads = request.method === "GET" || request.method === "HEAD"
  if (!reads) headers.set("origin", AIVORA_PHONE_ADDRESS)
  return fetch(`http://127.0.0.1:${AIVORA_PHONE_PORT}${url.pathname}${url.search}`, {
    method: request.method,
    headers,
    ...(reads ? {} : { body: Buffer.from(await request.arrayBuffer()) }),
  })
}

function measure() {
  const shown = (element) => {
    const { width, height } = element.getBoundingClientRect()
    return width > 0 && height > 0 && element.checkVisibility({ checkVisibilityCSS: true })
  }
  const name = (element) =>
    element.getAttribute("aria-label") ||
    element.textContent?.trim().slice(0, 40) ||
    element.dataset.slotName ||
    element.tagName
  const all = [...document.querySelectorAll("body, body *")].filter(shown)
  const sideways = all.filter(
    (element) =>
      element.scrollWidth > element.clientWidth + 1 &&
      ["auto", "scroll"].includes(getComputedStyle(element).overflowX),
  )
  const outside = all.filter((element) => {
    if (!element.matches("button, input, textarea, a")) return false
    const { left, right } = element.getBoundingClientRect()
    return left < -1 || right > innerWidth + 1
  })
  const small = all.filter((element) => {
    if (
      !element.matches(
        "[data-slot-name=composer] button, [data-slot-name=main] > header button, [role=dialog] > header button",
      )
    )
      return false
    const box = element.getBoundingClientRect()
    const area = getComputedStyle(element, "::after")
    return (
      Math.max(box.width, Number.parseFloat(area.width) || 0) < 43.5 ||
      Math.max(box.height, Number.parseFloat(area.height) || 0) < 43.5
    )
  })
  const box = document.querySelector("[data-slot-name=composer]:not([hidden]) textarea")
  const menu = document.querySelector("[data-slot-name=composer-menu]")?.getBoundingClientRect()
  return {
    width: innerWidth,
    pageOverflow: document.documentElement.scrollWidth - innerWidth,
    sideways: sideways.map(name),
    outside: outside.map(name),
    small: small.map(name),
    boxInside: box === null ? null : box.getBoundingClientRect().bottom <= innerHeight,
    boxFont: box === null ? null : Number.parseFloat(getComputedStyle(box).fontSize),
    ...(menu === undefined ? {} : { menuInside: menu.top >= 0 && menu.bottom <= innerHeight }),
  }
}

function seeCard() {
  const card = document.querySelector("[data-slot-name=client-card]")
  const toggle = document.querySelector('button[aria-label="Datos del cliente"]')
  const box = card?.getBoundingClientRect()
  const meets = (element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect()
    return left < box.right && right > box.left && top < box.bottom && bottom > box.top
  }
  const others = document.querySelectorAll(
    "[data-slot-name=composer] *, [data-slot-name=empty-state] *, [data-side-panel], header",
  )
  return {
    shown: card !== null,
    covers: card === null ? [] : [...others].filter(meets).map((one) => one.tagName),
    pressed: toggle?.getAttribute("aria-pressed") ?? null,
    disabled: toggle?.getAttribute("aria-disabled") ?? null,
  }
}

async function drive() {
  await app.whenReady()
  session.defaultSession.protocol.handle("https", toPc)
  const window = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    frame: false,
    webPreferences: { backgroundThrottling: false },
  })
  const { webContents } = window
  const run = (code) => webContents.executeJavaScript(code, true)
  const until = async (what, code) => {
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      if (!webContents.isLoading() && (await run(code).catch(() => false))) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const page = await run("document.body.innerText").catch(() => "")
    throw new Error(`timed out waiting for ${what}:\n${page}`)
  }
  const button = (label) =>
    `[...document.querySelectorAll("button")].find((one) => one.checkVisibility() && !one.disabled && (one.getAttribute("aria-label") ?? one.textContent.trim()) === ${JSON.stringify(label)})`
  const press = async (label) => {
    await until(`the button ${label}`, `${button(label)} !== undefined`)
    await run(`${button(label)}.click()`)
  }
  const touch = async (label) => {
    await until(
      `nothing over the button ${label}`,
      `(() => {
        const one = ${button(label)}
        const { left, top, width, height } = one.getBoundingClientRect()
        return one.contains(document.elementFromPoint(left + width / 2, top + height / 2))
      })()`,
    )
    await press(label)
  }
  const says = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`
  const fills = (height) =>
    `innerHeight === ${height} && Math.round(document.querySelector("#root").getBoundingClientRect().height) === ${height}`
  const report = {}
  const look = async (stage) => {
    await until(
      `the end of the motion at ${stage}`,
      `document.getAnimations().every((one) => one.playState !== "running" || one.effect.getComputedTiming().endTime === Infinity)`,
    )
    report[stage] = await run(`(${measure})()`)
  }
  const screen = (height, width = WIDTH) =>
    webContents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: true,
    })

  webContents.debugger.attach("1.3")
  await webContents.loadURL("about:blank")
  await screen(HEIGHT)
  await webContents.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 1,
  })
  await webContents.loadURL(`${AIVORA_PHONE_ADDRESS}/vincular`)
  await until("the code form", `document.querySelector("form")?.hidden === false`)
  await look("pairing")
  await run(`document.querySelector("#code").value = ${JSON.stringify(AIVORA_PHONE_CODE)}`)
  await press("Vincular")

  await until("the message box", `document.querySelector("[data-slot-name=composer] textarea")`)
  await until("the touch layout", `matchMedia("(pointer: coarse)").matches`)
  await until("the piece", says("Revisar en lote"))
  await look("chat")
  await screen(HEIGHT - KEYBOARD)
  await until("the smaller screen", fills(HEIGHT - KEYBOARD))
  await look("keyboard")

  const field = `document.querySelector("[data-slot-name=composer]:not([hidden]) textarea")`
  const type = (text) =>
    run(`(() => {
      const box = ${field}
      const { set } = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")
      set.call(box, ${JSON.stringify(text)})
      box.dispatchEvent(new Event("input", { bubbles: true }))
    })()`)
  const option = (text) =>
    `[...document.querySelectorAll("[data-slot-name=composer-menu] [role=option]")].find((one) => one.textContent.startsWith(${JSON.stringify(text)}))`
  const noMenu = `document.querySelector("[data-slot-name=composer-menu]") === null && ${field}.value === ""`
  const picker = `document.querySelector("[data-slot-name=model-picker-open]").getAttribute("aria-expanded")`
  const key = (name) =>
    run(
      `${field}.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(name)}, bubbles: true, cancelable: true }))`,
    )
  await type("/")
  await until("the menu", `${option("Cambiar modelo")} !== undefined`)
  await look("menu")
  await key("ArrowDown")
  await until("the second option", `${option("Cambiar modelo")}?.ariaSelected === "true"`)
  await key("Escape")
  await until(
    "the closed menu",
    `document.querySelector("[data-slot-name=composer-menu]") === null`,
  )
  await type("")
  for (const choose of [() => key("Tab"), () => run(`${option("Cambiar modelo")}.click()`)]) {
    await type("/mod")
    await until("the command first", `${option("Cambiar modelo")}?.ariaSelected === "true"`)
    await choose()
    await until("the model picker", `${noMenu} && ${picker} === "true"`)
    await run(`document.querySelector("[data-slot-name=model-picker-open]").click()`)
    await until("the closed picker", `${picker} === "false"`)
  }
  await screen(HEIGHT)
  await until("the whole screen", fills(HEIGHT))

  await type("hola")
  const send = `document.querySelector("[data-slot-name=composer-actions] button[type=submit]:enabled")`
  await until("the send button", `${send} !== null`)
  await run(`${send}.click()`)
  await until("the approval", `${button("Approve")} !== undefined`)
  await look("approval")
  await press("Approve")
  await until("the answer", `!${says("Approve")}`)
  await press("Detener generación")
  await until("the stop", `document.querySelector("[data-slot-name=composer-stop]") === null`)

  await press("Abrir chats y secciones")
  await until("the chat list", `document.querySelector("[role=dialog] [data-slot-name=sidebar]")`)
  await look("chats")
  report.tooltips = await run(`document.querySelectorAll("[role=tooltip]").length`)
  const closed = `document.querySelector("[role=dialog]") === null`
  await touch("Cerrar chats y secciones")
  await until("the chat again", closed)
  await press("Abrir chats y secciones")
  await touch("Chat")
  await until("the chat after its own section", closed)

  await press("Revisar en lote")
  await until(
    "the piece image",
    `document.querySelector("[data-side-panel] img[data-slot-name=piece-image]")?.naturalWidth > 0`,
  )
  await look("piece")
  await run(`document.querySelector("[data-slot-name=lote-approve]").click()`)
  await until("the approval of the piece", says("Pieza aprobada."))

  pcIsOn = false
  await run(`window.dispatchEvent(new Event("online"))`)
  await until("the notice", says("Tu PC no responde"))
  await look("offline")
  await press("Reintentar")
  pcIsOn = true
  await until("the recovery", `!${says("Tu PC no responde")}`)

  const shown = `document.querySelector("[data-slot-name=client-card]") !== null`
  await run(
    `localStorage.setItem("aivora.sidebar-client-filter", ${JSON.stringify(AIVORA_PHONE_CLIENT)})`,
  )
  await screen(HEIGHT, WIDE)
  await webContents.loadURL(`${AIVORA_PHONE_ADDRESS}/`)
  await until("the wide chat", `document.querySelector("[data-slot-name=chat-header]")`)
  await press("Nuevo chat")
  await until("the approved piece in the card", `${shown} && ${says("1 aprobada sin fecha")}`)
  report.card = { wide: await run(`(${seeCard})()`) }
  await press("Datos del cliente")
  await until("the closed card", `!(${shown})`)
  report.card.closed = await run(`(${seeCard})()`)
  await press("Datos del cliente")
  await until("the card again", shown)
  report.card.reopened = await run(`(${seeCard})()`)
  await press("Barra lateral")
  await until("the card without room", `!(${shown})`)
  report.card.panel = await run(`(${seeCard})()`)
  await press("Barra lateral")
  await until("the card with room", shown)
  await screen(HEIGHT)
  await until(
    "the phone again",
    `!(${shown}) && ${button("Abrir chats y secciones")} !== undefined`,
  )
  report.card.phone = await run(`(${seeCard})()`)
  return report
}

const finish = (code, report) => {
  process.stdout.write(`[report] ${JSON.stringify(report)}\n`, () => app.exit(code))
}
drive().then(
  (report) => finish(0, report),
  (error) => finish(1, { failed: String(error?.stack ?? error) }),
)
