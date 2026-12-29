import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { REMOTE_MEDIA_PATH, REMOTE_MEDIA_TICKET_PATH } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { parseRange } from "../src/library/media-files.ts"
import { INTERFACE_POLICY } from "../src/remote/interface-files.ts"
import { TICKET_LIFE_MS } from "../src/remote/remote-access.ts"
import { launchRemote, type RemoteAivora } from "./lib/remote.ts"

const PUBLIC_DIR = fileURLToPath(new URL("../../web/public", import.meta.url))
const VIDEO = { clientId: "ca", id: "one", mime: "video/mp4" }
const BYTES = Buffer.from("0123456789")

let aivora: RemoteAivora
let interfaceDir: string

beforeEach(async () => {
  interfaceDir = mkdtempSync(join(tmpdir(), "aivora-interface-"))
  mkdirSync(join(interfaceDir, "assets"))
  writeFileSync(join(interfaceDir, "index.html"), "<!doctype html>")
  writeFileSync(join(interfaceDir, "secret.txt"), "secret")
  writeFileSync(join(interfaceDir, "assets", "index-1.js"), "run()")
  aivora = await launchRemote({ interfaceDir })
  mkdirSync(join(aivora.dir, "media", "ca"), { recursive: true })
  writeFileSync(join(aivora.dir, "media", "ca", "one.mp4"), BYTES)
})

afterEach(async () => {
  await aivora.close()
  rmSync(interfaceDir, { recursive: true, force: true })
})

const askTicket = (key: string, target: unknown = VIDEO) =>
  aivora.call("POST", REMOTE_MEDIA_TICKET_PATH, {
    headers: { authorization: `Bearer ${key}` },
    body: target,
  })

async function ticketUrl(key: string): Promise<string> {
  const answer = await askTicket(key)
  expect(answer.status).toBe(200)
  return (JSON.parse(String(answer.body)) as { url: string }).url
}

describe("the interface at the remote address", () => {
  it("is served without a key, with a policy and no sniffing", async () => {
    const page = await aivora.call("GET", "/")
    expect(page.status).toBe(200)
    expect(String(page.body)).toBe("<!doctype html>")
    expect(page.headers).toMatchObject({
      "content-security-policy": INTERFACE_POLICY,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    })
    const script = await aivora.call("GET", "/assets/index-1.js")
    expect(script.headers["content-type"]).toContain("text/javascript")
    expect(String(script.body)).toBe("run()")
  })

  it("serves what a phone needs to install it, checked again on every visit", async () => {
    cpSync(PUBLIC_DIR, interfaceDir, { recursive: true })
    const read = async (path: string) => {
      const answer = await aivora.call("GET", path)
      expect(answer.status, path).toBe(200)
      expect(answer.headers["cache-control"], path).toBe("no-cache")
      return answer
    }
    const manifest = await read("/manifest.webmanifest")
    expect(manifest.headers["content-type"]).toBe("application/manifest+json")
    expect((await read("/sw.js")).headers["content-type"]).toContain("text/javascript")
    const { icons, ...app } = JSON.parse(String(manifest.body)) as {
      icons: { src: string; sizes: string; type: string; purpose?: string }[]
    }
    expect(app).toMatchObject({ start_url: "/", scope: "/", display: "standalone" })
    expect(icons.map(({ sizes, purpose }) => [sizes, purpose ?? "any"])).toEqual(
      expect.arrayContaining([
        ["192x192", "any"],
        ["512x512", "any"],
        ["512x512", "maskable"],
      ]),
    )
    const apple = { src: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }
    for (const { src, sizes, type } of [...icons, apple]) {
      const { headers, body } = await read(src)
      expect(headers["content-type"], src).toBe(type)
      expect(`${body.readUInt32BE(16)}x${body.readUInt32BE(20)}`, src).toBe(sizes)
    }
  })

  it("has the policy of the window, without its local connections and without framing", () => {
    const html = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8")
    const [, policy = ""] = /content="(default-src[^"]*)"/.exec(html) ?? []
    expect(INTERFACE_POLICY).toBe(
      `${policy.replace(" http://127.0.0.1:*", "")}; frame-ancestors 'none'`,
    )
  })

  it("does not exist on the port of the window", async () => {
    for (const path of ["/", "/sw.js", "/assets/index-1.js", REMOTE_MEDIA_PATH]) {
      const { status } = await fetch(`http://127.0.0.1:${aivora.windowPort}${path}`, {
        headers: {
          authorization: "Bearer launch-token-for-tests",
          origin: "http://127.0.0.1:5173",
        },
      })
      expect(status, path).toBe(404)
    }
  })

  it.each([
    "/assets/",
    "/assets/missing.js",
    "/assets/../secret.txt",
    "/assets/..%2Fsecret.txt",
    "/assets/%2e%2e/secret.txt",
    "/assets/..%5Csecret.txt",
    "/assets/..\\secret.txt",
    "/assets/C:/Windows/win.ini",
    "/secret.txt",
  ])("does not serve %s", async (path) => {
    const answer = await aivora.call("GET", path)
    expect(answer.status).toBeGreaterThanOrEqual(400)
    expect(String(answer.body)).not.toContain("secret")
  })
})

describe("the media of a piece", () => {
  it("opens with a ticket, whole or in parts", async () => {
    const { key } = await aivora.pair()
    const url = await ticketUrl(key)
    expect(url).not.toContain(key)

    const whole = await aivora.call("GET", url)
    expect(whole.status).toBe(200)
    expect(whole.body).toEqual(BYTES)
    expect(whole.headers).toMatchObject({
      "accept-ranges": "bytes",
      "content-type": "video/mp4",
      "x-content-type-options": "nosniff",
    })

    const middle = await aivora.call("GET", url, { headers: { range: "bytes=4-6" } })
    expect(middle.status).toBe(206)
    expect(middle.headers["content-range"]).toBe("bytes 4-6/10")
    expect(String(middle.body)).toBe("456")

    const beyond = await aivora.call("GET", url, { headers: { range: "bytes=10-" } })
    expect(beyond.status).toBe(416)
    expect(beyond.headers["content-range"]).toBe("bytes */10")
  })

  it.each([
    ["bytes=0-", { start: 0, end: 9 }],
    ["bytes=8-99", { start: 8, end: 9 }],
    ["bytes=-3", { start: 7, end: 9 }],
    ["bytes=-99", { start: 0, end: 9 }],
    ["bytes=-0", "unsatisfiable"],
    ["bytes=10-12", "unsatisfiable"],
    ["bytes=5-2", undefined],
    ["bytes=0-1,4-5", undefined],
    ["bytes=-", undefined],
    ["bytes=a-b", undefined],
    ["items=0-1", undefined],
    [undefined, undefined],
  ])("reads the range %s", (header, expected) => {
    expect(parseRange(header, 10)).toEqual(expected)
  })

  it.each([
    { ...VIDEO, id: "../ca/one" },
    { ...VIDEO, id: "..%2Fone" },
    { ...VIDEO, id: "/etc/passwd" },
    { ...VIDEO, id: "C:\\Windows\\win" },
    { ...VIDEO, id: "one.mp4" },
    { ...VIDEO, clientId: ".." },
    { ...VIDEO, clientId: "C:" },
    { ...VIDEO, mime: "text/html" },
    { ...VIDEO, mime: "image/svg+xml" },
    null,
  ])("gives no ticket for %j", async (target) => {
    const { key } = await aivora.pair()
    expect((await askTicket(key, target)).status).toBe(400)
  })

  it("does not follow a link that leaves the media folder", async () => {
    const outside = join(aivora.dir, "outside")
    mkdirSync(outside)
    writeFileSync(join(outside, "one.mp4"), "private")
    symlinkSync(outside, join(aivora.dir, "media", "linked"), "junction")
    const { key } = await aivora.pair()
    expect((await askTicket(key, { ...VIDEO, clientId: "linked" })).status).toBe(404)
  })

  it("needs a ticket that is alive: not a key, not a made-up one, not an old one", async () => {
    const { key } = await aivora.pair()
    const authorization = `Bearer ${key}`
    const opened = await aivora.call("GET", REMOTE_MEDIA_PATH, { headers: { authorization } })
    expect(opened.status).toBe(401)
    expect((await aivora.call("GET", `${REMOTE_MEDIA_PATH}?ticket=${key}`)).status).toBe(401)

    const url = await ticketUrl(key)
    aivora.clock.now += TICKET_LIFE_MS - 1
    expect((await aivora.call("GET", url)).status).toBe(200)
    aivora.clock.now += TICKET_LIFE_MS - 1
    expect((await aivora.call("GET", url)).status).toBe(200)
    aivora.clock.now += TICKET_LIFE_MS
    expect((await aivora.call("GET", url)).status).toBe(401)
  })

  it("stops with the device that asked for it", async () => {
    const lost = await aivora.pair()
    const kept = await aivora.pair()
    const [lostUrl, keptUrl] = [await ticketUrl(lost.key), await ticketUrl(kept.key)]
    await aivora.remote.run({ action: "revoke", id: lost.pairingId })
    expect((await aivora.call("GET", lostUrl)).status).toBe(401)
    expect((await aivora.call("GET", keptUrl)).status).toBe(200)
  })
})
