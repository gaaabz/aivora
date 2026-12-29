import type { RemoteCode, RemoteStatus } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { DevicesPaneView } from "../src/settings/panes/devices-pane"
import { PairingForm } from "../src/settings/panes/pairing-dialog"
import { askRemote, readRemoteBridge, shownCode } from "../src/settings/use-remote"

const ADDRESS = "https://pc.example.ts.net:8444"
const CLIENT = { id: "c1", name: "Casa Lima", initials: "CL", color: "#112233", brandNotes: "" }
const OFF: RemoteStatus = {
  installationId: "i1",
  enabled: false,
  tailscale: "ready",
  devices: [],
}
const CODE: RemoteCode = {
  code: "ABCD-EFGH",
  url: `${ADDRESS}/vincular#ABCD-EFGH`,
  expiresAt: "2026-12-29T10:05:00.000Z",
}
const ON: RemoteStatus = { ...OFF, enabled: true, address: ADDRESS }

function render(status: RemoteStatus, code?: RemoteCode): string {
  return renderToStaticMarkup(
    createElement(DevicesPaneView, {
      status,
      code,
      clients: [CLIENT],
      error: undefined,
      busy: false,
      onCreate: () => undefined,
      onRevoke: () => undefined,
      onChange: () => undefined,
    }),
  )
}

const SWITCH = /<button[^>]*role="switch"[^>]*>/

describe("the devices settings", () => {
  it("starts off and cannot pair until it is on", () => {
    const html = render(OFF)
    expect(html).toContain('aria-checked="false"')
    expect(html).toContain("activa antes el acceso remoto")
    expect(html.match(SWITCH)?.[0]).not.toContain(' disabled=""')
  })

  it.each([
    ["missing", "Descargar Tailscale"],
    ["signed_out", "inicia sesión"],
    ["stopped", "conéctalo"],
    ["no_https", "Abrir la página de DNS"],
  ] as const)("says what to do when Tailscale is %s", (tailscale, text) => {
    const html = render({ ...OFF, tailscale })
    expect(html).toContain(text)
    expect(html.match(SWITCH)?.[0]).toContain(' disabled=""')
  })

  it("shows the QR and the typed code while the code is alive", () => {
    const html = render({ ...ON, codeExpiresAt: CODE.expiresAt }, CODE)
    expect(html).toContain("Código QR para vincular otro equipo")
    expect(html).toContain(">ABCD-EFGH</code>")
    expect(html).toContain(ADDRESS)
  })

  it("forgets a code that was used, replaced or expired", () => {
    expect(shownCode({ ...ON, codeExpiresAt: CODE.expiresAt }, CODE)).toBe(CODE)
    expect(shownCode(ON, CODE)).toBeUndefined()
    expect(shownCode({ ...ON, codeExpiresAt: "2026-12-29T11:00:00.000Z" }, CODE)).toBeUndefined()
  })

  it("lists each device with its permission and a way to revoke it", () => {
    const at = "2026-12-29T10:00:00.000Z"
    const device = { createdAt: at, lastUsedAt: at }
    const html = render({
      ...ON,
      devices: [
        { ...device, id: "p1", name: "Mi teléfono", permission: "device", clients: [] },
        { ...device, id: "p2", name: "Ana", permission: "person", clients: ["c1"] },
      ],
    })
    expect(html).toContain("Mi dispositivo · Último uso")
    expect(html).toContain("Otra persona: Casa Lima · Último uso")
    expect(html).toContain('aria-label="Revocar Ana"')
  })

  it("asks for the clients only for another person", () => {
    const form = (initialPermission: "device" | "person") =>
      renderToStaticMarkup(
        createElement(PairingForm, {
          clients: [CLIENT],
          initialPermission,
          onCreate: async () => undefined,
          onClose: () => undefined,
        }),
      )
    expect(form("device")).not.toContain("Casa Lima")
    expect(form("person")).toContain("Casa Lima")
  })

  it("needs the desktop bridge", async () => {
    expect(readRemoteBridge({})).toBeUndefined()
    await expect(askRemote(undefined)).resolves.toMatchObject({ ok: false })
  })
})
