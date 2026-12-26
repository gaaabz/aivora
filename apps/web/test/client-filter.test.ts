import { describe, expect, it } from "vitest"

import {
  ALL_CLIENTS,
  clientFilterLabel,
  NO_CLIENT,
  passesClientFilter,
} from "../src/clients/client-choice"
import { CLIENTS } from "./clients-fixture"

describe("the shared client filter", () => {
  it("lets through everything, one client or what has no client", () => {
    expect(passesClientFilter(ALL_CLIENTS, "ca")).toBe(true)
    expect(passesClientFilter(ALL_CLIENTS, undefined)).toBe(true)
    expect(passesClientFilter("ca", "ca")).toBe(true)
    expect(passesClientFilter("ca", "gd")).toBe(false)
    expect(passesClientFilter("ca", undefined)).toBe(false)
    expect(passesClientFilter(NO_CLIENT, undefined)).toBe(true)
    expect(passesClientFilter(NO_CLIENT, "ca")).toBe(false)
  })

  it("names the filter", () => {
    const ready = { clients: CLIENTS, status: "ready" } as const
    expect(clientFilterLabel(ALL_CLIENTS, ready)).toBe("Todos los clientes")
    expect(clientFilterLabel(NO_CLIENT, ready)).toBe("Sin cliente")
    expect(clientFilterLabel("mp", ready)).toBe("Monte Pardo")
    expect(clientFilterLabel("gone", ready)).toBe("Cliente no disponible")
  })
})
