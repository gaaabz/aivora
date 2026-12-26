import { mkdtempSync } from "node:fs"
import { createServer, type RequestListener, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { networkInterfaces, tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { LIBRARY_LIMITS } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { ClientsStore } from "../src/clients/clients-store.ts"
import type { FitImage } from "../src/images/image-fitter.ts"
import { LibraryStore } from "../src/library/library-store.ts"
import { createMediaConverter } from "../src/library/media-converter.ts"
import {
  createDownload,
  type DownloadOptions,
  isPublicAddress,
} from "../src/library/web-download.ts"
import { pageImages } from "../src/library/web-page.ts"
import { LotesStore } from "../src/lotes/lotes-store.ts"
import { removeData } from "./lib/database.ts"
import { realPng } from "./lib/png.ts"

const idle = new AbortController().signal
const LOOPBACK = [{ address: "127.0.0.1", family: 4 }]

describe("the addresses that Aivora may open", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "100.100.100.200",
    "127.0.0.1",
    "168.63.129.16",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.2.1",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:8.8.8.8",
    "::7f00:1",
    "64:ff9b::a9fe:a9fe",
    "64:ff9b:1::1",
    "100::1",
    "2001::1",
    "2001:db8::1",
    "2002:7f00:1::1",
    "fc00::1",
    "fd00:ec2::254",
    "fe80::1",
    "fe80::1%eth0",
    "fec0::1",
    "ff02::1",
    "not an address",
  ])("never include %s", (address) => {
    expect(isPublicAddress(address)).toBe(false)
  })

  it.each(["8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1111", "2a00:1450:4003::1"])(
    "include %s",
    (address) => {
      expect(isPublicAddress(address)).toBe(true)
    },
  )

  it("never include one of this computer", () => {
    const own = Object.values(networkInterfaces()).flatMap((entries) => entries ?? [])
    for (const { address } of own) expect(isPublicAddress(address)).toBe(false)
  })
})

describe("the download", () => {
  let server: Server
  let port: number
  let answer: RequestListener

  beforeEach(async () => {
    server = createServer((request, response) => answer(request, response))
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    port = (server.address() as AddressInfo).port
  })

  afterEach(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })

  const get = (path: string, options: DownloadOptions = {}, maxBytes = 1024) =>
    createDownload({
      resolve: async () => LOOPBACK,
      isPublic: (address) => address === "127.0.0.1" || isPublicAddress(address),
      ...options,
    })({ url: path, accept: "text/html", maxBytes }, idle)
  const site = (path = "/") => `http://site.test:${port}${path}`

  it.each([
    "file:///c:/secret.png",
    "ftp://site.test/a.png",
    "data:image/png;base64,AAAA",
    "http://user:pass@site.test/",
    "//site.test/a.png",
    "",
  ])("refuses the address %s", async (url) => {
    await expect(get(url)).rejects.toMatchObject({ code: "invalid_url" })
  })

  it.each([
    "http://127.0.0.1/",
    "http://2130706433/",
    "http://0x7f.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://169.254.169.254/latest/meta-data/",
  ])("refuses the local address %s", async (url) => {
    await expect(get(url, { isPublic: isPublicAddress })).rejects.toMatchObject({
      code: "blocked_address",
    })
  })

  it("refuses a name when any of its addresses is private", async () => {
    const resolve = async () => [...LOOPBACK, { address: "10.0.0.1", family: 4 }]
    await expect(get(site(), { resolve })).rejects.toMatchObject({ code: "blocked_address" })
  })

  it("connects to the address it checked and sends nothing of the person", async () => {
    let asked = 0
    let headers: object = {}
    answer = (request, response) => {
      headers = request.headers
      response.setHeader("content-type", "text/html")
      response.end("hola")
    }
    const resolve = async () => {
      asked += 1
      return asked === 1 ? LOOPBACK : [{ address: "10.0.0.1", family: 4 }]
    }
    const page = await get(site("/a"), { resolve })
    expect(page).toMatchObject({ url: site("/a"), type: "text/html" })
    expect(page.body.toString()).toBe("hola")
    expect(asked).toBe(1)
    expect(Object.keys(headers).toSorted()).toEqual([
      "accept",
      "accept-encoding",
      "connection",
      "host",
      "user-agent",
    ])
  })

  it("checks the address again on every redirect", async () => {
    let served = 0
    answer = (_request, response) => {
      served += 1
      response.writeHead(302, { location: "/next" }).end()
    }
    let asked = 0
    const resolve = async () => {
      asked += 1
      return asked === 1 ? LOOPBACK : [{ address: "192.168.1.1", family: 4 }]
    }
    await expect(get(site(), { resolve })).rejects.toMatchObject({ code: "blocked_address" })
    expect(served).toBe(1)
  })

  it.each([
    ["http://10.0.0.1/", "blocked_address"],
    ["http://[fe80::1]/", "blocked_address"],
    ["file:///c:/secret.png", "invalid_url"],
    ["http://user:pass@site.test/", "invalid_url"],
    ["/again", "web_unavailable"],
  ])("does not follow a redirect to %s", async (location, code) => {
    answer = (_request, response) => response.writeHead(302, { location }).end()
    await expect(get(site())).rejects.toMatchObject({ code })
  })

  it("limits the bytes after it decompresses them", async () => {
    let size = 1024
    answer = (_request, response) => {
      response.setHeader("content-encoding", "gzip")
      response.end(gzipSync(Buffer.alloc(size)))
    }
    expect((await get(site())).body).toHaveLength(1024)
    size = 1_000_000
    await expect(get(site())).rejects.toMatchObject({ code: "too_large" })
  })

  it("stops when the web is slow, fails or the person cancels", async () => {
    answer = () => undefined
    await expect(get(site(), { timeoutMs: 50 })).rejects.toMatchObject({
      code: "web_unavailable",
      message: expect.stringContaining("tardó"),
    })
    const reason = new Error("stopped")
    const download = createDownload({ resolve: async () => LOOPBACK, isPublic: () => true })
    const request = { url: site(), accept: "*/*", maxBytes: 10 }
    await expect(download(request, AbortSignal.abort(reason))).rejects.toBe(reason)
    answer = (_request, response) => response.writeHead(404).end()
    await expect(get(site())).rejects.toMatchObject({ message: expect.stringContaining("404") })
  })
})

describe("the pictures of a page", () => {
  const read = (html: string, type = "text/html; charset=utf-8") =>
    pageImages({ url: "https://site.test/shop/", type, body: Buffer.from(html, "latin1") })

  it("puts the shared one first and takes the largest version of the others", () => {
    const html = `
      <img src="/logo.svg"><img src="data:image/gif;base64,AAAA"><img src="/dot.png" width=1 height=1>
      <img src="small.jpg" srcset="a.jpg?x=1&amp;y=2 400w, b.jpg 1600w" alt="Pan &quot;de&quot; masa">
      <img class=lazy src="data:," data-src='c.jpg' width="800" height="600">
      <img src="http://user:pass@site.test/d.jpg"><img src="b.jpg">
      <meta property="og:image" content="https://cdn.test/share.jpg"><img src="cut.jpg"`
    expect(read(html)).toEqual([
      { url: "https://cdn.test/share.jpg" },
      { url: "https://site.test/shop/b.jpg", alt: 'Pan "de" masa', width: 1600 },
      { url: "https://site.test/shop/c.jpg", width: 800, height: 600 },
    ])
  })

  it("respects the base and the letters of the page", () => {
    expect(
      read('<base href="/img/"><img src=a.png alt="Caf\xe9">', "text/html; charset=iso-8859-1"),
    ).toEqual([{ url: "https://site.test/img/a.png", alt: "Café" }])
  })

  it("refuses what is not a page and survives a hostile one", () => {
    expect(() => read("", "image/png")).toThrow("no es una página")
    const started = performance.now()
    expect(read('<img "'.repeat(200_000))).toEqual([])
    expect(read(`<img ${"a ".repeat(500_000)}>`)).toEqual([])
    expect(performance.now() - started).toBeLessThan(5000)
  })
})

describe("a picture saved from the internet", () => {
  const web = { image: "https://site.test/pan.png", page: "https://site.test/" }
  let dir: string
  let clientId: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "aivora-web-images-"))
  })

  afterEach(() => {
    removeData(dir)
  })

  function open(body: Buffer, fit?: FitImage) {
    const clients = new ClientsStore({ dir })
    clientId = clients
      .save({ name: "Sol", initials: "CL", color: "#22C55E", brandNotes: "" })
      .at(-1)?.id as string
    return new LibraryStore({
      dir,
      clients,
      lotes: new LotesStore({ dir, clients }),
      converter: createMediaConverter({ tools: () => undefined }),
      download: async ({ url }) => ({ url, type: "image/png", body }),
      ...(fit === undefined ? {} : { fit }),
    })
  }

  const jpeg = (width: number, height: number) => {
    const frame = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 0, 0, 0, 1, 1, 0x11, 0])
    frame.writeUInt16BE(height, 7)
    frame.writeUInt16BE(width, 9)
    return frame
  }

  it("keeps where it comes from", async () => {
    const library = open(realPng(20, 10))
    const saved = await library.saveFromWeb(clientId, "Pan", web, idle)
    expect(saved).toMatchObject({ name: "Pan", web, file: { width: 20, height: 10 } })
    expect(library.list(clientId)).toEqual([saved])
  })

  it("redraws a JPEG as a PNG within the size of the library", async () => {
    const library = open(jpeg(5120, 2560), async (_data, { width, height }) =>
      realPng(width, height),
    )
    const { file } = await library.saveFromWeb(clientId, "Pan", web, idle)
    expect(file).toMatchObject({ mime: "image/png", width: 2560, height: 1280 })
  })

  it.each([
    ["a page", Buffer.from("<!doctype html><html></html>"), "unsupported_type"],
    ["an SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), "unsupported_type"],
    ["an AVIF", Buffer.from("\0\0\0\x1cftypavif"), "unsupported_type"],
    ["a WebP without FFmpeg", Buffer.from("RIFF\0\0\0\0WEBPVP8 "), "converter_missing"],
    ["a cut PNG", realPng(20, 10).subarray(0, 40), "invalid_file"],
    ["too many pixels", jpeg(LIBRARY_LIMITS.imageSide, 16_000), "too_large"],
  ])("refuses %s by its content and keeps nothing", async (_name, body, code) => {
    const library = open(body)
    await expect(library.saveFromWeb(clientId, "Pan", web, idle)).rejects.toMatchObject({ code })
    expect(library.list(clientId)).toEqual([])
  })
})
