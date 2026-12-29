import type { VaultBridge, VaultEntry, VaultSnapshot } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { VaultPaneView } from "../src/settings/panes/vault-pane"
import { PastedKeyWarning, pastedKeyText } from "../src/vault/pasted-key-dialog"
import { findPastedKeys, withoutKey } from "../src/vault/pasted-keys"
import { askVault, NO_VAULT_BRIDGE_MESSAGE, VAULT_FAILED_MESSAGE } from "../src/vault/vault-model"
import { CLIENTS } from "./clients-fixture"

const GOOGLE = `AIza${"x".repeat(35)}`
const ENTRY: VaultEntry = {
  id: "1",
  name: "Mi Gemini",
  purpose: "media.google",
  changedAt: "2026-12-20T12:00:00.000Z",
  state: "unchecked",
}

describe("pasted keys", () => {
  it("finds the well-known formats", () => {
    for (const [value, label] of [
      [GOOGLE, "Google"],
      [`sk-ant-api03-${"x".repeat(30)}`, "Anthropic"],
      [`sk-proj-${"x".repeat(30)}`, "OpenAI"],
      [`ghp_${"x".repeat(36)}`, "GitHub"],
      [`xoxb-${"1".repeat(24)}`, "Slack"],
      [`sk_live_${"x".repeat(24)}`, "Stripe"],
      ["-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----", "Clave privada"],
    ]) {
      expect(findPastedKeys(`usa esto: ${value}.`)).toMatchObject([{ label, value }])
    }
  })

  it("leaves ordinary text alone", () => {
    for (const text of [
      "hola",
      "la clave empieza por AIza y sigue",
      "sk-learn y sk-proj-corta",
      `https://example.com/${"a".repeat(80)}`,
      `${GOOGLE}demasiado`,
    ]) {
      expect(findPastedKeys(text)).toEqual([])
    }
  })

  it("takes every copy of the key out of the message", () => {
    expect(withoutKey(`${GOOGLE} haz un post ${GOOGLE}`, GOOGLE)).toBe("haz un post")
    expect(withoutKey(`usa ${GOOGLE} hoy`, GOOGLE)).toBe("usa hoy")
  })

  it("offers to save it without drawing it, except a Claude key", () => {
    const draw = (text: string): string => {
      const [pastedKey] = findPastedKeys(text)
      if (pastedKey === undefined) throw new Error("a key was expected")
      const nothing = (): void => undefined
      return (
        pastedKeyText(pastedKey) +
        renderToStaticMarkup(
          createElement(PastedKeyWarning, {
            pastedKey,
            clients: CLIENTS,
            onSave: async () => undefined,
            onRemove: nothing,
            onSend: nothing,
          }),
        )
      )
    }
    const google = draw(GOOGLE)
    expect(google).toContain("Guardar y quitar")
    expect(google).toContain("Enviar igualmente")
    expect(google).not.toContain(GOOGLE)
    const claude = draw(`sk-ant-api03-${"x".repeat(30)}`)
    expect(claude).not.toContain("Guardar y quitar")
    expect(claude).toContain("Quitar del mensaje")
  })
})

describe("the keys pane", () => {
  function draw(changes: Partial<VaultSnapshot>): string {
    return renderToStaticMarkup(
      createElement(VaultPaneView, {
        vault: { encryption: true, damaged: false, entries: [ENTRY], accesses: [], ...changes },
        error: undefined,
        clients: CLIENTS,
        onChange: async () => undefined,
      }),
    )
  }

  it("shows the name, the use, the owner, the last change and an honest state", () => {
    const html = draw({})
    for (const text of ["Mi Gemini", "Google Gemini", "Toda la app", "2026", "Sin comprobar"]) {
      expect(html).toContain(text)
    }
    expect(html).not.toContain("Funciona")
    expect(draw({ entries: [{ ...ENTRY, state: "works" }] })).toContain("Funciona")
    expect(draw({ entries: [{ ...ENTRY, state: "unreadable" }] })).toContain(
      "Hay que volver a escribirla",
    )
    expect(draw({ entries: [{ ...ENTRY, clientId: "nadie" }] })).toContain("Cliente desconocido")
  })

  it("lists the saved accesses with a masked account and a way to delete them", () => {
    const access = {
      id: "2",
      network: "instagram",
      clientId: "nadie",
      account: "so•••",
      changedAt: "2026-12-20T12:00:00.000Z",
      readable: true,
    } as const
    const html = draw({ accesses: [access] })
    expect(html).toContain("Instagram · so•••")
    expect(html).toContain("Borrar el acceso de Instagram de Cliente desconocido")
    expect(draw({ accesses: [{ ...access, account: "", readable: false }] })).toContain(
      "No se puede leer",
    )
    expect(draw({})).toContain("Todavía no hay accesos guardados")
    expect(draw({ encryption: false })).toContain("ni el acceso de las redes")
  })

  it("explains a system without encryption and a damaged file", () => {
    const none = draw({ encryption: false, entries: [] })
    expect(none).toContain("llavero seguro")
    expect(none).not.toContain("Añadir clave")
    expect(draw({ damaged: true, entries: [] })).toContain("sin borrarlo")
  })

  it("answers its own words when the bridge is missing or breaks", async () => {
    const broken: VaultBridge = {
      listVault: () => Promise.reject(new Error("invented-value")),
      changeVault: () => Promise.reject(new Error("invented-value")),
    }
    expect(await askVault(undefined)).toMatchObject({
      refusal: { message: NO_VAULT_BRIDGE_MESSAGE },
    })
    expect(await askVault(broken, { kind: "delete", id: "1" })).toMatchObject({
      refusal: { message: VAULT_FAILED_MESSAGE },
    })
  })
})
