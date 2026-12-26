import type {
  BrowserAccessAnswer,
  BrowserAccessOffer,
  BrowserAccessOutcome,
  BrowserAgentUse,
  BrowserBridge,
  BrowserViewBounds,
  SocialNetwork,
} from "@aivora/contracts"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import {
  type BrowserControlState,
  navigateBrowser,
  readBrowserStatus,
  toggleBrowser,
} from "@/browser/control"
import {
  type BrowserPanelState,
  closedPanel,
  INITIAL_PANEL,
  mergeControl,
  navigated,
  reloaded,
  submitted,
  toggled,
  toggledLocal,
  usedByAgent,
  withBlocked,
} from "@/browser/panel"

export interface BrowserToggleController {
  readonly refresh: () => Promise<void>
  readonly press: (pressed: boolean) => Promise<void>
}

export function createBrowserToggle(
  bridge: BrowserBridge | undefined,
  apply: (state: BrowserControlState) => void,
): BrowserToggleController {
  return {
    refresh: async () => apply(await readBrowserStatus(bridge)),
    press: async (pressed) => apply(await toggleBrowser(bridge, pressed)),
  }
}

function readBridge(): BrowserBridge | undefined {
  return typeof window === "undefined" ? undefined : window.aivora?.browser
}

export interface BrowserPanel {
  readonly embedded: boolean
  readonly clientId?: string | undefined
  readonly network?: SocialNetwork | null
  readonly agent?: BrowserAgentUse | null
  readonly access?: BrowserAccessOffer | null
  readonly answerAccess?: (answer: BrowserAccessAnswer) => Promise<BrowserAccessOutcome>
  readonly state: BrowserPanelState
  readonly toggle: () => void
  readonly close: () => void
  readonly setDraft: (draft: string) => void
  readonly go: () => void
  readonly reload: () => void
  readonly external: () => void
  readonly reportBounds?: (bounds: BrowserViewBounds | null) => void
}

export function useBrowserPanel(
  initialOpen = false,
  clientId?: string,
  held = false,
): BrowserPanel {
  const bridge = useMemo(readBridge, [])
  const [state, setState] = useState<BrowserPanelState>({ ...INITIAL_PANEL, open: initialOpen })
  const [network, setNetwork] = useState<SocialNetwork | null>(null)
  const [use, setUse] = useState<BrowserAgentUse | null>(null)
  const agent = use?.clientId === clientId ? use : null
  const [offer, setOffer] = useState<BrowserAccessOffer | null>(null)
  const access = offer?.clientId === clientId ? offer : null
  const latest = useRef(state)
  latest.current = state

  const controller = useMemo(
    () => createBrowserToggle(bridge, (control) => setState((s) => mergeControl(s, control))),
    [bridge],
  )

  useEffect(() => {
    if (bridge !== undefined) void controller.refresh()
  }, [bridge, controller])

  useEffect(
    () => bridge?.onBlocked?.((origin) => setState((s) => withBlocked(s, origin))),
    [bridge],
  )

  useEffect(() => bridge?.onNetwork?.(setNetwork), [bridge])

  useEffect(() => bridge?.onAgent?.(setUse), [bridge])

  useEffect(() => bridge?.onAccess?.(setOffer), [bridge])

  useEffect(() => {
    if (agent !== null && !held) setState((s) => usedByAgent(s, agent.url))
  }, [agent, held])

  const shownFor = useRef(clientId)
  const wasHeld = useRef(held)
  useEffect(() => {
    const released = wasHeld.current && !held
    if (shownFor.current === clientId && !released) {
      wasHeld.current = held
      return
    }
    shownFor.current = clientId
    wasHeld.current = held
    if (bridge === undefined || held) return
    setState(INITIAL_PANEL)
    void controller.press(true)
  }, [bridge, clientId, controller, held])

  const navigate = useCallback(
    async (url: string) => {
      const control = await navigateBrowser(bridge, url, clientId)
      if (shownFor.current === clientId) setState((s) => navigated(s, control))
    },
    [bridge, clientId],
  )

  const show = useCallback(async () => {
    setState((s) => ({ ...s, blocked: [] }))
    const control = await toggleBrowser(bridge, false, clientId)
    if (shownFor.current === clientId) setState((s) => toggled(s, control))
  }, [bridge, clientId])

  const leave = useCallback(async () => {
    await bridge?.close(true).catch(() => undefined)
    await controller.press(true)
  }, [bridge, controller])

  const toggle = useCallback(() => {
    if (held) return
    if (bridge === undefined) setState(toggledLocal)
    else if (latest.current.open) void leave()
    else void show()
  }, [bridge, held, leave, show])

  const close = useCallback(() => {
    if (bridge === undefined) setState(closedPanel)
    else void leave()
  }, [bridge, leave])

  const go = useCallback(() => {
    const next = submitted(latest.current)
    if (next === null) return
    setState(next)
    if (bridge !== undefined) void navigate(next.url)
  }, [bridge, navigate])

  const reload = useCallback(() => {
    const { url } = latest.current
    if (bridge === undefined) setState(reloaded)
    else if (url !== "") void navigate(url)
  }, [bridge, navigate])

  const external = useCallback(() => {
    const { url } = latest.current
    if (url !== "") window.open(url, "_blank", "noopener")
  }, [])

  const setDraft = useCallback((draft: string) => setState((s) => ({ ...s, draft })), [])

  const answerAccess = useCallback(
    async (answer: BrowserAccessAnswer): Promise<BrowserAccessOutcome> => {
      const failed = { ok: false, message: "No se pudo guardar el acceso." } as const
      return (await bridge?.answerAccess?.(answer).catch(() => failed)) ?? failed
    },
    [bridge],
  )

  const reportBounds = useCallback(
    (bounds: BrowserViewBounds | null) => {
      bridge?.setBounds?.(bounds, held ? undefined : clientId).catch(() => undefined)
    },
    [bridge, clientId, held],
  )

  return {
    embedded: bridge === undefined,
    clientId,
    network,
    agent,
    access,
    answerAccess,
    state,
    toggle,
    close,
    setDraft,
    go,
    reload,
    external,
    reportBounds,
  }
}
