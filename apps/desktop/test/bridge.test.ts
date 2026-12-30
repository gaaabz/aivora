import type { BackendConfig, BrowserOpenOutcome, BrowserViewStatus } from "@aivora/contracts"
import { describe, expect, it } from "vitest"
import { createBridge } from "../src/bridge.ts"
import {
  BACKEND_CONFIG_CHANNEL,
  BROWSER_BLOCKED_CHANNEL,
  BROWSER_BOUNDS_CHANNEL,
  BROWSER_CLOSE_CHANNEL,
  BROWSER_OPEN_CHANNEL,
  BROWSER_PROFILE_CHANNEL,
  BROWSER_STATUS_CHANNEL,
} from "../src/channels.ts"

/**
 * S5 a, the preload side: the object the window actually receives.
 *
 * The bridge is built from an injected invoker so its shape can be asserted here, in Node, as a
 * value — `Object.keys` over the exposed object, every method routed to one fixed channel. That is
 * the property that matters: the renderer holds three named browser methods and no generic `send`,
 * so the set of things it can ask main for is a closed list rather than whatever a caller types.
 *
 * What this file cannot observe is `contextBridge.exposeInMainWorld` itself, which needs a real
 * Electron process; `preload.ts` is one line calling `exposeInMainWorld` with this bridge, and
 * `browser-host.test.ts` observes the renderer side of the same contract through the runner.
 */

/** Every name a passthrough would have to be called to exist, none of which may be exposed. */
const PASSTHROUGH_NAMES = [
  "send",
  "sendSync",
  "invoke",
  "on",
  "once",
  "postMessage",
  "require",
  "ipcRenderer",
] as const

describe("the bridge preload exposes on window.aivora", () => {
  it("exposes exactly the browser methods and no generic send", () => {
    const bridge = createBridge(async () => undefined)

    expect(Object.keys(bridge).sort()).toEqual([
      "appUpdate",
      "backgroundSettings",
      "browser",
      "changeAppUpdate",
      "changeBackgroundSettings",
      "changeLote",
      "changeMemory",
      "changeProviderSetup",
      "changePublication",
      "changeRemote",
      "changeTask",
      "changeVault",
      "changeVideoSuite",
      "chooseFolder",
      "clientFolder",
      "fillClientFolder",
      "getBackendConfig",
      "getProviderSettings",
      "listClients",
      "listLotes",
      "listProviders",
      "listPublications",
      "listTasks",
      "listVault",
      "memoryEntries",
      "memoryStatus",
      "onAppUpdate",
      "openClientFolder",
      "providerSetup",
      "readMedia",
      "refreshProviders",
      "remoteStatus",
      "saveClient",
      "session",
      "setObsidianFolder",
      "setProviderSettings",
      "videoStatus",
    ])
    expect(Object.keys(bridge.browser).sort()).toEqual([
      "answerAccess",
      "capture",
      "close",
      "onAccess",
      "onAgent",
      "onBlocked",
      "onNetwork",
      "open",
      "profile",
      "setBounds",
      "status",
    ])
    for (const name of Object.keys(bridge.browser)) {
      expect(typeof bridge.browser[name as keyof typeof bridge.browser], name).toBe("function")
    }

    const exposed: Record<string, unknown> = { ...bridge, ...bridge.browser }
    for (const name of PASSTHROUGH_NAMES) {
      expect(name in bridge, `bridge.${name}`).toBe(false)
      expect(name in bridge.browser, `bridge.browser.${name}`).toBe(false)
      expect(name in exposed, name).toBe(false)
    }

    // Fixed at the boundary: a renderer cannot add a method to what it was given.
    expect(Object.isFrozen(bridge)).toBe(true)
    expect(Object.isFrozen(bridge.browser)).toBe(true)
  })

  it("routes each method to its own fixed channel and nothing else", async () => {
    const config: BackendConfig = { baseUrl: "http://127.0.0.1:43871", token: "launch-token" }
    const opened: BrowserOpenOutcome = {
      ok: true,
      status: { open: true, url: "http://127.0.0.1:4401/" },
    }
    const viewStatus: BrowserViewStatus = { open: false }
    const answers: Record<string, unknown> = {
      [BACKEND_CONFIG_CHANNEL]: config,
      [BROWSER_OPEN_CHANNEL]: opened,
      [BROWSER_CLOSE_CHANNEL]: "main answered something close must ignore",
      [BROWSER_STATUS_CHANNEL]: viewStatus,
    }
    const calls: { channel: string; args: unknown[] }[] = []
    const bridge = createBridge(async (channel, ...args) => {
      calls.push({ channel, args })
      return answers[channel]
    })

    // The M1 getter keeps its old behaviour: same channel, same answer, untouched.
    await expect(bridge.getBackendConfig()).resolves.toEqual(config)
    await expect(bridge.browser.open("http://127.0.0.1:4401/")).resolves.toEqual(opened)
    await expect(bridge.browser.open()).resolves.toEqual(opened)
    await expect(bridge.browser.status()).resolves.toEqual(viewStatus)
    // `close` hands the renderer nothing back, so main's answer cannot become a leak.
    await expect(bridge.browser.close()).resolves.toBeUndefined()

    expect(calls).toEqual([
      { channel: BACKEND_CONFIG_CHANNEL, args: [] },
      { channel: BROWSER_OPEN_CHANNEL, args: ["http://127.0.0.1:4401/"] },
      { channel: BROWSER_OPEN_CHANNEL, args: [undefined] },
      { channel: BROWSER_STATUS_CHANNEL, args: [] },
      { channel: BROWSER_CLOSE_CHANNEL, args: [] },
    ])

    // The channels are a closed list of fixed names, all of them the app's own.
    expect([...new Set(calls.map((call) => call.channel))].sort()).toEqual(
      [
        BACKEND_CONFIG_CHANNEL,
        BROWSER_CLOSE_CHANNEL,
        BROWSER_OPEN_CHANNEL,
        BROWSER_STATUS_CHANNEL,
      ].sort(),
    )
    for (const call of calls) expect(call.channel.startsWith("aivora:")).toBe(true)
  })

  it("names the client of an open, sends profile commands and hears only blocked origins", async () => {
    const calls: unknown[][] = []
    const listeners = new Map<string, (payload: unknown) => void>()
    const bridge = createBridge(
      async (...args) => {
        calls.push(args)
      },
      (channel, handler) => {
        listeners.set(channel, handler)
        return () => listeners.delete(channel)
      },
    )
    const blocked: string[] = []
    const command = { operation: "enable_meta", clientId: "client-a" } as const

    await bridge.browser.open(undefined, "client-a")
    await bridge.browser.profile?.(command)
    const release = bridge.browser.onBlocked?.((origin) => blocked.push(origin))
    listeners.get(BROWSER_BLOCKED_CHANNEL)?.("https://blocked.test")
    listeners.get(BROWSER_BLOCKED_CHANNEL)?.({ url: "https://blocked.test/?token=1" })
    release?.()

    expect(calls).toEqual([
      [BROWSER_OPEN_CHANNEL, undefined, "client-a"],
      [BROWSER_PROFILE_CHANNEL, command],
    ])
    expect(blocked).toEqual(["https://blocked.test"])
    expect(listeners.size).toBe(0)
  })

  it("validates bounds in the preload before they reach main", async () => {
    const calls: { channel: string; args: unknown[] }[] = []
    const bridge = createBridge(
      async (channel, ...args) => {
        calls.push({ channel, args })
        return "main answered something setBounds must ignore"
      },
      undefined,
      () => ({ width: 1280, height: 800 }),
    )
    const setBounds = bridge.browser.setBounds as (bounds: unknown) => Promise<void>

    await expect(setBounds({ x: 760, y: 44, width: 520, height: 756 })).resolves.toBeUndefined()
    await expect(setBounds(null)).resolves.toBeUndefined()

    await expect(setBounds({ x: Number.NaN, y: 0, width: 1, height: 1 })).rejects.toThrow(
      "browser bounds rejected: bounds.x must be a finite number",
    )
    await expect(setBounds({ x: 0, y: -1, width: 1, height: 1 })).rejects.toThrow(
      "browser bounds rejected: bounds.y must not be negative",
    )
    await expect(setBounds({ x: 761, y: 44, width: 520, height: 756 })).rejects.toThrow(
      "browser bounds rejected: bounds must lie within the window",
    )
    await expect(setBounds("760,44,520,756")).rejects.toThrow(
      "browser bounds rejected: bounds must be an object or null",
    )

    expect(calls).toEqual([
      { channel: BROWSER_BOUNDS_CHANNEL, args: [{ x: 760, y: 44, width: 520, height: 756 }] },
      { channel: BROWSER_BOUNDS_CHANNEL, args: [null] },
    ])
  })
})
