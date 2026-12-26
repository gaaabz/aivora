import { type BrowserProfileOutcome, META_ORIGINS, TIKTOK_ORIGINS } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import {
  ClientBrowserView,
  type ClientBrowserViewProps,
  runProfile,
} from "../src/clients/client-browser"

function render(overrides: Partial<ClientBrowserViewProps> = {}): string {
  return renderToStaticMarkup(
    createElement(ClientBrowserView, {
      profile: { metaEnabled: false, tiktokEnabled: false, restartNeeded: false },
      confirming: null,
      busy: false,
      error: undefined,
      onConfirming: () => undefined,
      onRun: () => undefined,
      ...overrides,
    }),
  )
}

describe("the browser of a client in its settings", () => {
  it("lists the exact sites and turns Meta and TikTok on apart", () => {
    const html = render()
    for (const origin of [...META_ORIGINS, ...TIKTOK_ORIGINS]) expect(html).toContain(origin)
    expect(html).toContain("guarda el acceso cifrado solo si dices")
    const states = (markup: string): unknown[] =>
      ["Meta", "TikTok"].map((name) =>
        markup
          .match(/<button[^>]*role="switch"[^>]*>/g)
          ?.find((one) => one.includes(`Usar ${name}`)),
      )
    for (const state of states(html)) expect(state).toContain('aria-checked="false"')
    const [meta, tiktok] = states(
      render({ profile: { metaEnabled: true, tiktokEnabled: false, restartNeeded: false } }),
    )
    expect(meta).toContain('aria-checked="true"')
    expect(tiktok).toContain('aria-checked="false"')
  })

  it("says what is lost before closing the session or deleting the profile", () => {
    expect(render({ confirming: "close_session" })).toContain(
      "Tendrás que iniciar sesión otra vez.",
    )
    const html = render({ confirming: "delete" })
    expect(html).toContain("todos los datos guardados del navegador")
    expect(html).toContain("No se puede deshacer.")
    expect(html).toContain("su acceso guardado en Claves")
    expect(html).toContain("Cancelar")
  })

  it("asks for a restart after deleting and disables the actions until then", () => {
    const html = render({
      profile: { metaEnabled: false, tiktokEnabled: false, restartNeeded: true },
    })
    expect(html).toContain("Reinicia Aivora")
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(4)
  })
})

describe("runProfile", () => {
  it("sends one command and survives a window without a bridge or a broken one", async () => {
    const outcome: BrowserProfileOutcome = {
      ok: true,
      profile: { metaEnabled: true, tiktokEnabled: false, restartNeeded: false },
    }
    const profile = vi.fn(async () => outcome)
    const bridge = { open: vi.fn(), close: vi.fn(), status: vi.fn(), profile }
    await expect(runProfile(bridge, "a", "enable_meta")).resolves.toEqual(outcome)
    expect(profile).toHaveBeenCalledExactlyOnceWith({ operation: "enable_meta", clientId: "a" })
    await expect(runProfile(undefined, "a", "delete")).resolves.toMatchObject({ ok: false })
    profile.mockRejectedValueOnce(new Error("roto"))
    await expect(runProfile(bridge, "a", "delete")).resolves.toMatchObject({ ok: false })
  })
})
