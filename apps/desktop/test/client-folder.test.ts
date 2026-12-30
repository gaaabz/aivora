import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createBridge } from "../src/bridge.ts"
import {
  CLIENT_FOLDER_CHANNEL,
  CLIENT_FOLDER_FILL_CHANNEL,
  CLIENT_FOLDER_OPEN_CHANNEL,
  FOLDER_CHOOSE_CHANNEL,
} from "../src/channels.ts"
import { createClientFolderClient } from "../src/client-folder.ts"

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-open-folder-"))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function clientWith(answer: unknown) {
  const openFolder = vi.fn(async () => "")
  const showFile = vi.fn()
  const request = vi.fn(async (_url: URL | string, _init?: RequestInit) => Response.json(answer))
  const client = createClientFolderClient({
    baseUrl: () => "http://127.0.0.1:1",
    token: () => "launch-token",
    origin: () => "http://localhost:5173",
    openFolder,
    showFile,
    fetch: request as typeof fetch,
  })
  return { client, openFolder, showFile, request }
}

describe("opening the folder of a client", () => {
  it("uses its own fixed channels", async () => {
    const calls: unknown[][] = []
    const bridge = createBridge(async (...args) => {
      calls.push(args)
      return undefined
    })
    await bridge.clientFolder("a")
    await bridge.fillClientFolder("a")
    await bridge.openClientFolder("a", "p")
    await bridge.chooseFolder()
    expect(calls).toEqual([
      [CLIENT_FOLDER_CHANNEL, "a"],
      [CLIENT_FOLDER_FILL_CHANNEL, "a"],
      [CLIENT_FOLDER_OPEN_CHANNEL, "a", "p"],
      [FOLDER_CHOOSE_CHANNEL],
    ])
  })

  it("opens a folder, but only shows a file", async () => {
    const folder = clientWith({ ok: true, place: { path: dir, isFile: false } })
    await expect(folder.client.open("a", "p")).resolves.toEqual({ ok: true })
    expect(folder.openFolder).toHaveBeenCalledExactlyOnceWith(dir)
    expect(JSON.parse(String(folder.request.mock.calls[0]?.[1]?.body))).toEqual({
      action: "locate",
      clientId: "a",
      pieceId: "p",
    })

    const path = join(dir, "texto.md")
    writeFileSync(path, "")
    const file = clientWith({ ok: true, place: { path, isFile: true } })
    await expect(file.client.open("a")).resolves.toEqual({ ok: true })
    expect(file.showFile).toHaveBeenCalledExactlyOnceWith(path)
    expect(file.openFolder).not.toHaveBeenCalled()
  })

  it("never runs a file, a missing path or a malformed request", async () => {
    const path = join(dir, "programa.exe")
    writeFileSync(path, "")
    for (const wrong of [path, join(dir, "nada")]) {
      const { client, openFolder } = clientWith({ ok: true, place: { path: wrong, isFile: false } })
      await expect(client.open("a")).resolves.toMatchObject({ ok: false })
      expect(openFolder).not.toHaveBeenCalled()
    }
    const { client, request } = clientWith({})
    await expect(client.open("../a")).resolves.toMatchObject({ ok: false })
    await expect(client.status()).resolves.toMatchObject({ ok: false })
    expect(request).not.toHaveBeenCalled()
  })

  it("hands over the reason of the backend", async () => {
    const { client } = clientWith({ ok: false, message: "No se encuentra la carpeta." })
    await expect(client.open("a")).resolves.toEqual({
      ok: false,
      message: "No se encuentra la carpeta.",
    })
  })
})
