import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { INITIAL_PANEL, usedByAgent } from "../src/browser/panel"
import { AccessOfferBar } from "../src/chat/browser-access-offer"
import { AgentUseBar, BrowserRequestView } from "../src/chat/browser-request"

function render(
  need: "show" | "permission" | "sign_in" | "captcha",
  busy = false,
  remote = false,
): string {
  return renderToStaticMarkup(
    createElement(BrowserRequestView, {
      need,
      network: "instagram",
      busy,
      error: null,
      remote,
      onAllow: () => undefined,
      onDismiss: () => undefined,
    }),
  )
}

describe("the browser request in the chat", () => {
  it("allows a network with one button", () => {
    const html = render("permission")
    expect(html).toContain("¿Permites abrir Instagram?")
    expect(html).toContain("Permitir Instagram")
    expect(html).toContain("Ahora no")
  })

  it("sends the person to the computer when it is seen from another device", () => {
    const html = render("permission", false, true)
    expect(html).toContain("Hazlo en la PC donde corre Aivora")
    expect(html).not.toContain("Permitir Instagram")
  })

  it("asks to sign in and only offers to cancel", () => {
    const html = render("sign_in")
    expect(html).toContain("Inicia sesión en Instagram")
    expect(html).toContain("Cancelar")
    expect(html).not.toContain("Permitir")
  })
})

describe("the offer to save an access", () => {
  function offer(saved: boolean): string {
    return renderToStaticMarkup(
      createElement(AccessOfferBar, {
        offer: { clientId: "a", network: "instagram", account: "so•••", saved },
        busy: false,
        onAnswer: () => undefined,
      }),
    )
  }

  it("names the network and the masked account, and needs a yes or a no", () => {
    const html = offer(false)
    expect(html).toContain("¿Guardar el acceso de Instagram?")
    expect(html).toContain("so•••")
    expect(html).toContain("Ahora no")
    expect(html).toContain("Guardar")
  })

  it("offers to update an access that was already saved", () => {
    expect(offer(true)).toContain("¿Actualizar el acceso de Instagram?")
  })
})

describe("the panel while the agent uses it", () => {
  it("opens at the page of the agent", () => {
    const url = "https://www.instagram.com/sol/"
    expect(usedByAgent(INITIAL_PANEL, url)).toMatchObject({ open: true, url, draft: url })
    expect(usedByAgent(INITIAL_PANEL, undefined)).toMatchObject({ open: true, url: "" })
  })

  it("says so and can be stopped", () => {
    const html = renderToStaticMarkup(
      createElement(AgentUseBar, { stopping: false, onStop: () => undefined }),
    )
    expect(html).toContain("El agente está usando el navegador")
    expect(html).toContain("Detener")
  })
})
