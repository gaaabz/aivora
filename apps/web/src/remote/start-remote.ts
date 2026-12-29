import { REMOTE_KEY_ITEM, REMOTE_PAGE_PATH, REMOTE_SESSION_PATH } from "@aivora/contracts"

import { createNetworkBridge } from "./network-bridge"
import type { OnWake } from "./session-stream"

const onWake: OnWake = (wake) => {
  const online = (): void => wake(true)
  const shown = (): void => {
    if (document.visibilityState === "visible") wake(false)
  }
  window.addEventListener("online", online)
  window.addEventListener("pageshow", shown)
  document.addEventListener("visibilitychange", shown)
  return () => {
    window.removeEventListener("online", online)
    window.removeEventListener("pageshow", shown)
    document.removeEventListener("visibilitychange", shown)
  }
}

export function startRemote(): boolean {
  if (location.protocol !== "https:") return true
  const leave = (): void => location.replace(REMOTE_PAGE_PATH)
  const key = localStorage.getItem(REMOTE_KEY_ITEM)
  if (key === null) {
    leave()
    return false
  }
  Object.defineProperty(window, "aivora", {
    value: createNetworkBridge({ origin: location.origin, key, onUnauthorized: leave, onWake }),
  })
  void fetch(REMOTE_SESSION_PATH, { headers: { authorization: `Bearer ${key}` } })
    .then(async (answer) => {
      if (answer.status === 401) leave()
      else if (answer.ok && (await answer.json()).permission !== "device") leave()
    })
    .catch(() => undefined)
  return true
}
