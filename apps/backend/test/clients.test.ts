import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Client } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { CLIENTS_FILE, ClientsStore } from "../src/clients/clients-store.ts"
import { writeRecord } from "../src/database.ts"
import { startServer } from "../src/server.ts"
import { removeData, setAsideIn } from "./lib/database.ts"

const DRAFT = { name: "Sol", initials: "S", color: "#22C55E", brandNotes: "Cercano" }

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-clients-"))
})

afterEach(() => {
  removeData(dir)
})

describe("ClientsStore", () => {
  it("keeps created and edited clients, with the same id, after a restart", () => {
    const [created] = new ClientsStore({ dir }).save(DRAFT)
    expect(created?.id).toMatch(/^[0-9a-f-]{36}$/)
    const edited = { ...(created as Client), name: "Sol y Luna", folder: dir }
    new ClientsStore({ dir }).save(edited)
    expect(new ClientsStore({ dir }).list()).toEqual([edited])
  })

  it("keeps the linked page across edits, says only its name, and removes it when asked", () => {
    const page = { pageId: "100000000000001", businessId: "200000000000002", name: "Sol Lima" }
    const store = new ClientsStore({ dir })
    const [client] = store.save(DRAFT) as [Client]
    store.linkMetaPage(client.id, page)
    store.save({ ...client, name: "Sol y Luna" })
    const again = new ClientsStore({ dir })
    expect(again.metaPageOf(client.id)).toEqual(page)
    expect(again.list()).toEqual([{ ...client, name: "Sol y Luna", metaPageName: "Sol Lima" }])
    expect(again.clientsWithPage(page.pageId).map(({ id }) => id)).toEqual([client.id])
    again.save({ ...client, unlinkMetaPage: true })
    expect(new ClientsStore({ dir }).metaPageOf(client.id)).toBeUndefined()
    expect(new ClientsStore({ dir }).list()).toEqual([client])
  })

  it("loads a client saved before pages existed, and drops a page it cannot read", () => {
    const old = { ...DRAFT, id: "a", facebookAccount: "Sol" }
    const damaged = { ...old, id: "b", metaPage: { pageId: "1x", name: "Sol" } }
    writeRecord(dir, CLIENTS_FILE, JSON.stringify({ version: 1, clients: [old, damaged] }))
    const store = new ClientsStore({ dir })
    expect(store.list()).toEqual([old, { ...old, id: "b" }])
    expect(store.metaPageOf("b")).toBeUndefined()
  })

  it("gives every client its own id, even with the same name", () => {
    const store = new ClientsStore({ dir })
    store.save(DRAFT)
    const ids = store.save(DRAFT).map((client) => client.id)
    expect(new Set(ids).size).toBe(2)
  })

  it("does not create a client for an id it does not know", () => {
    const store = new ClientsStore({ dir })
    expect(() => store.save({ ...DRAFT, id: "unknown" })).toThrow("ya no existe")
    expect(store.list()).toEqual([])
  })

  it("asks for a real folder, but keeps one that disappeared later", () => {
    const store = new ClientsStore({ dir })
    const folder = join(dir, "sol")
    expect(() => store.save({ ...DRAFT, folder })).toThrow("La carpeta no existe")
    expect(() => store.save({ ...DRAFT, folder: "." })).toThrow("La carpeta no existe")
    mkdirSync(folder)
    const [client] = store.save({ ...DRAFT, folder })
    rmSync(folder, { recursive: true })
    expect(store.save({ ...(client as Client), name: "Otro" })[0]).toMatchObject({
      name: "Otro",
      folder,
    })
  })

  it.each([
    ["broken JSON", "{ nope"],
    ["another shape", JSON.stringify({ version: 1, clients: {} })],
    ["another version", JSON.stringify({ version: 2, clients: [] })],
    ["an invalid client", JSON.stringify({ version: 1, clients: [{ id: "a", name: "" }] })],
  ])("sets a damaged record aside untouched: %s", (_name, body) => {
    writeRecord(dir, CLIENTS_FILE, body)
    const store = new ClientsStore({ dir })
    expect(store.list()).toEqual([])
    store.save(DRAFT)
    expect(setAsideIn(dir, CLIENTS_FILE)).toEqual([body])
    expect(new ClientsStore({ dir }).list()).toHaveLength(1)
  })

  it("does not claim a client was saved when the disk refuses", () => {
    const blocked = join(dir, "blocked")
    writeFileSync(blocked, "")
    const store = new ClientsStore({ dir: blocked })
    expect(() => store.save(DRAFT)).toThrow()
  })
})

describe("the clients route", () => {
  const headers = { authorization: "Bearer launch", origin: "http://localhost:5173" }

  it("never sends the identifiers of a linked page", async () => {
    const clients = new ClientsStore({ dir })
    const [client] = clients.save(DRAFT) as [Client]
    clients.linkMetaPage(client.id, { pageId: "100000000000001", name: "Sol Lima" })
    const server = await startServer({ token: "launch", allowedOrigins: [headers.origin], clients })
    try {
      const url = `http://127.0.0.1:${server.port}/clients`
      const text = await (await fetch(url, { headers })).text()
      expect(text).toContain("Sol Lima")
      expect(text).not.toContain("100000000000001")
    } finally {
      await server.close()
    }
  })

  it("lists, saves and refuses with a reason", async () => {
    const server = await startServer({
      token: "launch",
      allowedOrigins: [headers.origin],
      clients: new ClientsStore({ dir }),
    })
    const url = `http://127.0.0.1:${server.port}/clients`
    const put = (body: string) => fetch(url, { method: "PUT", headers, body })
    try {
      expect((await fetch(url)).status).toBe(401)
      expect((await fetch(url, { method: "DELETE", headers })).status).toBe(405)
      expect(await (await fetch(url, { headers })).json()).toEqual({ clients: [] })
      const saved = await put(JSON.stringify(DRAFT))
      expect(saved.status).toBe(200)
      expect(await saved.json()).toMatchObject({ clients: [DRAFT] })
      expect((await put("{")).status).toBe(400)
      const refused = await put(JSON.stringify({ ...DRAFT, name: "" }))
      expect(refused.status).toBe(400)
      expect(await refused.json()).toMatchObject({ message: "El nombre es obligatorio." })
      expect((await put(JSON.stringify({ ...DRAFT, id: "unknown" }))).status).toBe(404)
    } finally {
      await server.close()
    }
  })
})
