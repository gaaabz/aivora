import type { ProviderSetup } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  ProviderSetupCard,
  type ProviderSetupCardProps,
  setupLabel,
} from "../src/settings/panes/provider-setup-card"
import {
  askProviderSetup,
  finishedDrivers,
  NO_SETUP_BRIDGE_MESSAGE,
  readProviderSetupBridge,
} from "../src/settings/provider-setup"

const MISSING: ProviderSetup = {
  driver: "claude",
  state: "missing",
  device: "win32-x64",
  source: "downloads.claude.ai",
  checking: false,
  canUpdate: false,
  downloadBytes: 328_457_888,
}
const READY: ProviderSetup = {
  ...MISSING,
  state: "installed",
  origin: "managed",
  version: "2.1.355",
  canUpdate: true,
}

const card = (setup: ProviderSetup, props: Partial<ProviderSetupCardProps> = {}) =>
  renderToStaticMarkup(
    createElement(ProviderSetupCard, { setup, onChange: () => undefined, ...props }),
  )

describe("the setup of a provider", () => {
  it("offers a missing provider with its size and source", () => {
    const html = card(MISSING)
    for (const text of ["Instalar", "328 MB", "downloads.claude.ai"]) expect(html).toContain(text)
    expect(card({ ...MISSING, error: "Sin conexión." })).toContain("Reintentar")
    expect(card(MISSING, { ownPath: true })).toBe("")
    expect(card({ ...MISSING, state: "unsupported", device: "linux-ia32" })).toContain("linux-ia32")
  })

  it("shows the progress and can be cancelled", () => {
    const html = card({ ...MISSING, task: "install", percent: 42 })
    expect(html).toContain("42 %")
    expect(html).toContain("Cancelar")
    const own = card({ ...READY, origin: "own", task: "update" })
    expect(own).toContain("propio actualizador")
    expect(own).not.toContain("Cancelar")
  })

  it("guides the sign-in", () => {
    const signedOut = { instanceId: "claude", auth: "unauthenticated", installed: true } as const
    expect(card(READY, signedOut)).toContain("Iniciar sesión")
    const waiting = { ...READY, task: "sign-in", signInUrl: "https://claude.com/a" } as const
    expect(card(waiting)).toContain("https://claude.com/a")
    expect(card(waiting)).toContain("Código de inicio de sesión")
    expect(card({ ...waiting, driver: "codex" })).not.toContain("Código de inicio de sesión")
  })

  it("updates with a button or says how", () => {
    expect(card(READY)).toBe("")
    expect(card({ ...READY, latest: "2.1.356" })).toContain("Actualizar")
    const manual = card({
      ...READY,
      latest: "2.1.356",
      canUpdate: false,
      updateCommand: "winget upgrade Anthropic.ClaudeCode",
    })
    expect(manual).toContain("winget upgrade Anthropic.ClaudeCode")
    expect(manual).not.toContain("<button")
  })

  it("summarises the state in the list", () => {
    expect(setupLabel(MISSING)).toBe("Sin instalar")
    expect(setupLabel({ ...MISSING, task: "install", percent: 5 })).toBe("Instalando 5 %")
    expect(setupLabel({ ...READY, latest: "2.1.356" })).toBe("Versión nueva: 2.1.356")
    expect(setupLabel({ ...READY, latest: "2.1.356" }, "unauthenticated")).toBeUndefined()
    expect(setupLabel(READY)).toBeUndefined()
  })
})

describe("following the setup", () => {
  it("notices when a task ends or the installed copy changes", () => {
    expect(finishedDrivers([], [READY])).toEqual([])
    expect(finishedDrivers([{ ...READY, task: "sign-in" }], [READY])).toEqual(["claude"])
    expect(finishedDrivers([MISSING], [READY])).toEqual(["claude"])
    expect(finishedDrivers([READY], [READY])).toEqual([])
  })

  it("reports a missing bridge", async () => {
    expect(readProviderSetupBridge({})).toBeUndefined()
    expect(await askProviderSetup(undefined)).toEqual({
      ok: false,
      message: NO_SETUP_BRIDGE_MESSAGE,
    })
  })
})
