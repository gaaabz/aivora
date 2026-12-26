import {
  type BrowserAccessOffer,
  type BrowserAccessOutcome,
  isClientId,
  type SocialNetwork,
} from "@aivora/contracts"
import type { Cookies, WebContents } from "electron"
import { ACCESS_PAGES, accessNetwork, isSignInPage, isVerificationPage } from "./browser-policy.ts"
import { type AccessVault, maskAccount, type NetworkAccess } from "./vault.ts"

const ACCESS_WORLD = 1310
const LIFETIME_MS = 5 * 60_000
const FIELDS_WAIT_MS = 60_000
const MAX_FIELD_LENGTH = 1024

const SESSION_COOKIES: Readonly<
  Record<SocialNetwork, { readonly url: string; readonly name: string }>
> = {
  instagram: { url: "https://www.instagram.com/", name: "sessionid" },
  facebook: { url: "https://www.facebook.com/", name: "c_user" },
  tiktok: { url: "https://www.tiktok.com/", name: "sessionid" },
}

const NOT_AN_ACCESS = [
  'input[autocomplete~="new-password"]',
  'input[autocomplete~="one-time-code"]',
  'input[name="approvals_code"]',
  'input[name="verificationCode"]',
].join(",")

const CLOSED_MESSAGE =
  "La pregunta ya no está abierta. Aivora volverá a preguntarte cuando inicies sesión de nuevo."
const NOT_SAVED_MESSAGE = "No se pudo guardar el acceso. No se cambió nada."

function fieldsCode(network: SocialNetwork): string {
  return `const here = () => window === window.top &&
    ${JSON.stringify(ACCESS_PAGES[network])}.includes(location.origin + location.pathname.replace(/\\/$/, ""))
  const usable = (field) => !field.disabled && !field.readOnly && field.checkVisibility({ visibilityProperty: true })
  const fields = () => {
    if (!here() || document.querySelector(${JSON.stringify(NOT_AN_ACCESS)}) !== null) return null
    const passwords = [...document.querySelectorAll('input[type="password"]')].filter(usable)
    if (passwords.length !== 1) return null
    const [password] = passwords
    const accounts = [...(password.form ?? document).querySelectorAll("input")].filter(
      (field) => ["text", "email", "tel"].includes(field.type) && usable(field),
    )
    return accounts.length === 1 ? { account: accounts[0], password } : null
  }`
}

function waitCode(network: SocialNetwork): string {
  return `new Promise((resolve) => {
  ${fieldsCode(network)}
  const end = Date.now() + ${String(FIELDS_WAIT_MS)}
  const look = () => {
    if (fields() !== null) resolve(true)
    else if (!here() || Date.now() > end) resolve(false)
    else setTimeout(look, 250)
  }
  look()
})`
}

function fillCode(network: SocialNetwork, { account, password }: NetworkAccess): string {
  return `(() => {
  ${fieldsCode(network)}
  const found = fields()
  if (found === null || found.account.value !== "" || found.password.value !== "") return
  for (const [field, value] of [
    [found.account, ${JSON.stringify(account)}],
    [found.password, ${JSON.stringify(password)}],
  ]) {
    field.value = value
    field.dispatchEvent(new Event("input", { bubbles: true }))
    field.dispatchEvent(new Event("change", { bubbles: true }))
  }
})()`
}

function typedCode(network: SocialNetwork): string {
  return `new Promise((resolve) => {
  ${fieldsCode(network)}
  const stop = (value) => {
    removeEventListener("click", read, true)
    removeEventListener("keydown", read, true)
    resolve(value)
  }
  const read = (event) => {
    if (!here()) return stop(null)
    if (!event.isTrusted || (event.type === "keydown" && event.key !== "Enter")) return
    const found = fields()
    if (found === null || found.account.value.trim() === "" || found.password.value === "") return
    stop({ account: found.account.value.trim(), password: found.password.value })
  }
  addEventListener("click", read, true)
  addEventListener("keydown", read, true)
})`
}

function isAccess(value: unknown): value is NetworkAccess {
  if (typeof value !== "object" || value === null) return false
  const { account, password } = value as Record<string, unknown>
  return [account, password].every(
    (field) => typeof field === "string" && field !== "" && field.length <= MAX_FIELD_LENGTH,
  )
}

export interface AccessView {
  readonly contents: Pick<
    WebContents,
    "executeJavaScriptInIsolatedWorld" | "getURL" | "isDestroyed" | "on"
  >
  readonly clientId: string
  readonly cookies: Pick<Cookies, "get">
}

export interface BrowserAccessOptions {
  readonly vault: AccessVault
  readonly onOffer: (offer: BrowserAccessOffer | null) => void
}

export interface BrowserAccess {
  attach(view: AccessView): () => void
  answer(input: unknown): Promise<BrowserAccessOutcome>
}

interface Held extends NetworkAccess {
  readonly view: AccessView
  readonly network: SocialNetwork
  offered: boolean
  timer: ReturnType<typeof setTimeout>
}

export function createBrowserAccess({ vault, onOffer }: BrowserAccessOptions): BrowserAccess {
  let held: Held | undefined

  function drop(): void {
    if (held === undefined) return
    clearTimeout(held.timer)
    const { offered } = held
    held = undefined
    if (offered) onOffer(null)
  }

  async function offer(typed: Held): Promise<void> {
    const { view, network, account, password } = typed
    const { clientId, cookies } = view
    try {
      const [session, saved] = await Promise.all([
        cookies.get(SESSION_COOKIES[network]),
        vault.findAccess(clientId, network),
      ])
      if (held !== typed || typed.offered) return
      const signedIn = session.some(({ value }) => value !== "")
      if (!signedIn || (saved?.account === account && saved.password === password)) {
        drop()
        return
      }
      typed.offered = true
      clearTimeout(typed.timer)
      typed.timer = setTimeout(drop, LIFETIME_MS)
      onOffer({ clientId, network, account: maskAccount(account), saved: saved !== undefined })
    } catch {
      if (held === typed) drop()
    }
  }

  function attach(view: AccessView): () => void {
    const { contents, clientId } = view
    let turn = 0
    let live = true

    const isCurrent = (network: SocialNetwork, mine: number): boolean =>
      live &&
      turn === mine &&
      !contents.isDestroyed() &&
      accessNetwork(contents.getURL()) === network

    const run = (code: string): Promise<unknown> =>
      contents.executeJavaScriptInIsolatedWorld(ACCESS_WORLD, [{ code }]).catch(() => undefined)

    async function fill(network: SocialNetwork, mine: number): Promise<void> {
      if ((await run(waitCode(network))) !== true) return
      const access = await vault.findAccess(clientId, network).catch(() => undefined)
      if (access !== undefined && isCurrent(network, mine)) await run(fillCode(network, access))
    }

    async function watch(network: SocialNetwork, mine: number): Promise<void> {
      while (isCurrent(network, mine)) {
        const typed = await run(typedCode(network))
        if (!isAccess(typed) || !isCurrent(network, mine)) return
        drop()
        const { account, password } = typed
        const timer = setTimeout(drop, LIFETIME_MS)
        held = { view, network, account, password, offered: false, timer }
      }
    }

    function moved(url: string): void {
      if (!live) return
      turn += 1
      if (accessNetwork(url) !== undefined) {
        drop()
        return
      }
      if (held === undefined || held.offered || isVerificationPage(url)) return
      if (isSignInPage(url)) drop()
      else void offer(held)
    }

    function start(): void {
      if (!live || contents.isDestroyed()) return
      const network = accessNetwork(contents.getURL())
      if (network === undefined || !vault.canEncrypt()) return
      turn += 1
      void fill(network, turn)
      void watch(network, turn)
    }

    contents.on("dom-ready", start)
    contents.on("did-navigate", (_event, url) => moved(url))
    contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
      if (!isMainFrame) return
      moved(url)
      start()
    })

    return () => {
      live = false
      if (held?.view === view) drop()
    }
  }

  async function answer(input: unknown): Promise<BrowserAccessOutcome> {
    const { clientId, network, save } = (input ?? {}) as Record<string, unknown>
    if (
      held?.offered !== true ||
      !isClientId(clientId) ||
      held.view.clientId !== clientId ||
      held.network !== network ||
      typeof save !== "boolean"
    ) {
      return { ok: false, message: CLOSED_MESSAGE }
    }
    const { account, password } = held
    const chosen = held.network
    drop()
    if (!save || (await vault.saveAccess(clientId, chosen, { account, password }))) {
      return { ok: true }
    }
    return { ok: false, message: NOT_SAVED_MESSAGE }
  }

  return { attach, answer }
}
