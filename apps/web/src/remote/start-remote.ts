import { REMOTE_KEY_ITEM, REMOTE_PAGE_PATH, REMOTE_SESSION_PATH } from "@aivora/contracts"

import { type ConnectionState, createConnection, isOutdated, shareConnection } from "./connection"
import { followKeyboard } from "./keyboard"
import { createNetworkBridge, UNANSWERED } from "./network-bridge"
import type { OnWake } from "./session-stream"

const PROBE_MS = 8000
const CONFIRM_MS = 1000
const RETRY_MS = 5000

const wakes = new Set<(networkChanged: boolean) => void>()

const onWake: OnWake = (wake) => {
  wakes.add(wake)
  return () => wakes.delete(wake)
}

function wakeAll(networkChanged: boolean): void {
  for (const wake of [...wakes]) wake(networkChanged)
}

async function servedPage(signal: AbortSignal): Promise<string | undefined> {
  const page = await fetch("/", { cache: "no-store", signal })
  return page.ok ? page.text() : undefined
}

export function startRemote(): boolean {
  if (location.protocol !== "https:") return true
  const leave = (): void => location.replace(REMOTE_PAGE_PATH)
  const key = localStorage.getItem(REMOTE_KEY_ITEM)
  if (key === null) {
    leave()
    return false
  }

  const probe = async (): Promise<ConnectionState> => {
    const signal = AbortSignal.timeout(PROBE_MS)
    const headers = { authorization: `Bearer ${key}` }
    try {
      const answer = await fetch(REMOTE_SESSION_PATH, { headers, cache: "no-store", signal })
      if (UNANSWERED.includes(answer.status)) return "offline"
      if (answer.status === 401) leave()
      else if (answer.ok && (await answer.json()).permission !== "device") leave()
    } catch {
      return "offline"
    }
    const script = document.querySelector("script[type=module][src]")?.getAttribute("src")
    const page = await servedPage(signal).catch(() => undefined)
    return isOutdated(script, page) ? "outdated" : "connected"
  }
  const connection = createConnection({
    probe,
    onBack: () => wakeAll(true),
    confirmMs: CONFIRM_MS,
    retryMs: RETRY_MS,
  })
  shareConnection(connection)
  const check = (): void => void connection.check()

  let typed = false
  const onInput = (): void => {
    typed = true
  }
  document.addEventListener("input", onInput, { once: true, capture: true })
  connection.subscribe(() => {
    if (connection.getSnapshot() === "outdated" && !typed) location.reload()
  })

  const shown = (): void => {
    if (document.visibilityState !== "visible") return
    wakeAll(false)
    check()
  }
  window.addEventListener("online", () => {
    wakeAll(true)
    check()
  })
  window.addEventListener("pageshow", shown)
  document.addEventListener("visibilitychange", shown)

  document.documentElement.setAttribute("data-remote", "")
  followKeyboard()
  Object.defineProperty(window, "aivora", {
    value: createNetworkBridge({
      origin: location.origin,
      key,
      onUnauthorized: leave,
      onWake,
      onTrouble: check,
    }),
  })
  void navigator.serviceWorker
    ?.register("/sw.js", { updateViaCache: "none" })
    .catch(() => undefined)
  check()
  return true
}
