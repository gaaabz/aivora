import { EventEmitter } from "node:events"
import { fileURLToPath } from "node:url"
import { type AppUpdateState, RELEASES_URL } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  CHECK_INTERVAL_MS,
  CHECK_TIMEOUT_MS,
  createAppUpdates,
  FIRST_CHECK_MS,
  STALL_TIMEOUT_MS,
  type Updater,
} from "../src/app-updates.ts"

const INSTALLER = fileURLToPath(import.meta.url)

function offer(version: string) {
  return {
    isUpdateAvailable: true,
    updateInfo: { version, releaseDate: "2026-01-01T00:00:00.000Z", releaseNotes: "- Novedad" },
    cancellationToken: { cancel: vi.fn() },
  }
}

const upToDate = { isUpdateAvailable: false, updateInfo: { version: "1.0.0" } }

function setup(openPage?: (url: string) => void) {
  const events = new EventEmitter()
  const fake = Object.assign(events, {
    checkForUpdates: vi.fn(async (): Promise<unknown> => offer("1.1.0")),
    downloadUpdate: vi.fn(async (): Promise<string[]> => [INSTALLER]),
    install: vi.fn(() => true),
  })
  const states: AppUpdateState[] = []
  const quit = vi.fn()
  const relaunch = vi.fn()
  const updates = createAppUpdates({
    currentVersion: "1.0.0",
    updater: fake as unknown as Updater,
    onState: (state) => states.push(state),
    quit,
    relaunch,
    ...(openPage === undefined ? {} : { openPage }),
  })
  return { fake, states, quit, relaunch, updates }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe("the updates of the app", () => {
  it("are off outside the installed app and say why", async () => {
    const updates = createAppUpdates({
      currentVersion: "0.0.0",
      updater: undefined,
      onState: () => {},
      quit: () => {},
      relaunch: () => {},
    })
    expect(await updates.run("check")).toMatchObject({
      status: "disabled",
      message: "Las actualizaciones automáticas solo funcionan en la aplicación instalada.",
    })
  })

  it("are looked for shortly after opening and then every hour", async () => {
    const { fake, states } = setup()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS - 1)
    expect(fake.checkForUpdates).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(states.map(({ status }) => status)).toEqual(["checking", "available"])
    expect(states.at(-1)).toMatchObject({
      currentVersion: "1.0.0",
      version: "1.1.0",
      notes: { items: ["Novedad"], totalItems: 1 },
    })
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it("answer a search by hand: nothing new, files not ready yet, or the reason", async () => {
    const { fake, updates } = setup()
    fake.checkForUpdates.mockResolvedValueOnce(upToDate)
    expect((await updates.run("check")).status).toBe("up-to-date")
    fake.checkForUpdates.mockRejectedValueOnce(
      Object.assign(new Error("404"), { code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" }),
    )
    expect((await updates.run("check")).status).toBe("up-to-date")
    fake.checkForUpdates.mockRejectedValueOnce(new Error("No published versions on GitHub"))
    expect((await updates.run("check")).status).toBe("up-to-date")
    fake.checkForUpdates.mockRejectedValueOnce(new Error("net::ERR_INTERNET_DISCONNECTED"))
    expect(await updates.run("check")).toMatchObject({
      status: "error",
      message: "No hay conexión con el servidor de actualizaciones.",
    })
    fake.checkForUpdates.mockReturnValueOnce(new Promise(() => {}))
    const silent = updates.run("check")
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS)
    expect(await silent).toMatchObject({
      status: "error",
      message: "El servidor dejó de responder.",
    })
    expect((await updates.run("check")).status).toBe("available")
  })

  it("keep an offer when a later search fails", async () => {
    const { fake, updates } = setup()
    await updates.run("check")
    fake.checkForUpdates.mockRejectedValueOnce(new Error("net::ERR_FAILED"))
    expect(await updates.run("check")).toMatchObject({ status: "available", version: "1.1.0" })
  })

  it("download with a percentage and can be tried again after a failure", async () => {
    const { fake, states, updates } = setup()
    await updates.run("check")
    fake.downloadUpdate.mockRejectedValueOnce(new Error("sha512 checksum mismatch, expected x"))
    expect(await updates.run("download")).toMatchObject({
      status: "available",
      version: "1.1.0",
      message: "El archivo descargado no coincide con el publicado y se descartó.",
    })
    fake.downloadUpdate.mockRejectedValueOnce(new Error("net::ERR_CONTENT_LENGTH_MISMATCH"))
    expect((await updates.run("download")).message).toBe("La conexión se cortó.")
    fake.downloadUpdate.mockImplementationOnce(async () => {
      fake.emit("download-progress", { percent: 42.5 })
      return [INSTALLER]
    })
    expect(await updates.run("download")).toMatchObject({ status: "downloaded", message: null })
    expect(states.some(({ downloadPercent }) => downloadPercent === 42.5)).toBe(true)
  })

  it("stop a download that no longer moves", async () => {
    const { fake, updates } = setup()
    const found = offer("1.1.0")
    fake.checkForUpdates.mockResolvedValue(found)
    await updates.run("check")
    fake.downloadUpdate.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          found.cancellationToken.cancel.mockImplementation(() => reject(new Error("cancelled")))
        }),
    )
    const stuck = updates.run("download")
    await vi.advanceTimersByTimeAsync(STALL_TIMEOUT_MS)
    expect(await stuck).toMatchObject({
      status: "available",
      message: "El servidor dejó de responder.",
    })
  })

  it("do one thing at a time", async () => {
    const { fake, updates } = setup()
    await Promise.all([updates.run("check"), updates.run("check")])
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1)
    await Promise.all([updates.run("download"), updates.run("download")])
    expect(fake.downloadUpdate).toHaveBeenCalledTimes(1)
  })

  it("install only what was downloaded, once the app has closed", async () => {
    const { fake, quit, relaunch, updates } = setup()
    await updates.run("install")
    updates.installOnQuit()
    expect(quit).not.toHaveBeenCalled()
    expect(fake.install).not.toHaveBeenCalled()

    await updates.run("check")
    await updates.run("download")
    updates.installOnQuit()
    expect(fake.install).not.toHaveBeenCalled()

    await updates.run("install")
    expect(quit).toHaveBeenCalledTimes(1)
    expect(fake.install).not.toHaveBeenCalled()
    updates.installOnQuit()
    expect(fake.install).toHaveBeenCalledWith(true, true)
    fake.emit("error", new Error("no installer"))
    expect(relaunch).toHaveBeenCalledTimes(1)
  })

  it("offer the download again when the installer is gone", async () => {
    const { fake, quit, updates } = setup()
    fake.downloadUpdate.mockResolvedValueOnce(["Z:\\gone.exe"])
    await updates.run("check")
    await updates.run("download")
    expect(await updates.run("install")).toMatchObject({
      status: "available",
      message: "El instalador descargado ya no está en este equipo.",
    })
    expect(quit).not.toHaveBeenCalled()
  })

  it("only open the download page where the app cannot install them", async () => {
    const openPage = vi.fn()
    const { fake, quit, updates } = setup(openPage)
    expect((await updates.run("download")).opensDownloadPage).toBe(true)
    expect(openPage).not.toHaveBeenCalled()
    await updates.run("check")
    expect((await updates.run("download")).status).toBe("available")
    await updates.run("install")
    updates.installOnQuit()
    expect(openPage.mock.calls).toEqual([[`${RELEASES_URL}/tag/v1.1.0`]])
    expect(fake.downloadUpdate).not.toHaveBeenCalled()
    expect(fake.install).not.toHaveBeenCalled()
    expect(quit).not.toHaveBeenCalled()
  })

  it("ignore what is not one of the three actions", async () => {
    const { fake, updates } = setup()
    for (const other of [undefined, "https://example.com", { action: "check" }]) {
      expect((await updates.run(other)).status).toBe("idle")
    }
    expect(fake.checkForUpdates).not.toHaveBeenCalled()
  })
})
