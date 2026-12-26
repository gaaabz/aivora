import { lookup } from "node:dns/promises"
import { get as getHttp, type IncomingMessage } from "node:http"
import { get as getHttps } from "node:https"
import { BlockList, isIP, type LookupFunction } from "node:net"
import { networkInterfaces } from "node:os"
import { pipeline } from "node:stream/promises"
import { createBrotliDecompress, createGunzip } from "node:zlib"
import { isWebUrl } from "@aivora/contracts"
import { AgentToolError } from "../agent-tools/agent-tool.ts"
import { unlessAborted } from "../images/image-studio.ts"

const TIMEOUT_MS = 30_000
const MAX_REDIRECTS = 5
const REDIRECTS = new Set([301, 302, 303, 307, 308])
const DECODERS = { gzip: createGunzip, br: createBrotliDecompress }
const USER_AGENT = "Mozilla/5.0 (compatible; ImageFetcher/1.0)"

const RESERVED_V4: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["168.63.129.16", 32],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
]
const RESERVED_V6: readonly (readonly [string, number])[] = [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
]

const reserved = new BlockList()
for (const [net, prefix] of RESERVED_V4) reserved.addSubnet(net, prefix, "ipv4")
for (const [net, prefix] of RESERVED_V6) reserved.addSubnet(net, prefix, "ipv6")
const globalV6 = new BlockList()
globalV6.addSubnet("2000::", 3, "ipv6")

export interface Address {
  readonly address: string
  readonly family: number
}

export interface Downloaded {
  readonly url: string
  readonly type: string
  readonly body: Buffer
}

export interface DownloadRequest {
  readonly url: string
  readonly accept: string
  readonly maxBytes: number
}

export type Download = (request: DownloadRequest, signal: AbortSignal) => Promise<Downloaded>

export interface DownloadOptions {
  readonly resolve?: (host: string) => Promise<readonly Address[]>
  readonly isPublic?: (address: string) => boolean
  readonly timeoutMs?: number
}

export function isPublicAddress(address: string): boolean {
  const own = Object.values(networkInterfaces()).flatMap((entries) => entries ?? [])
  if (own.some((entry) => entry.address === address)) return false
  const family = isIP(address)
  if (family === 4) return !reserved.check(address, "ipv4")
  return family === 6 && globalV6.check(address, "ipv6") && !reserved.check(address, "ipv6")
}

function webUrl(address: string, base?: URL): URL {
  const url = URL.canParse(address, base?.href) ? new URL(address, base) : undefined
  if (url === undefined || !isWebUrl(url.href)) {
    throw new AgentToolError(
      "invalid_url",
      "La dirección debe ser pública, empezar por http o https y no llevar usuario ni contraseña.",
    )
  }
  return url
}

function open(
  url: URL,
  addresses: readonly Address[],
  accept: string,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  const checked: LookupFunction = (_host, { all }, done) => {
    const [first] = addresses
    if (all) done(null, [...addresses])
    else done(null, first?.address ?? "", first?.family)
  }
  const get = url.protocol === "https:" ? getHttps : getHttp
  const headers = { accept, "accept-encoding": "gzip, br", "user-agent": USER_AGENT }
  return new Promise((resolve, reject) => {
    get(url, { agent: false, lookup: checked, signal, headers }, resolve).on("error", reject)
  })
}

async function read(
  response: IncomingMessage,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  let excess: AgentToolError | undefined
  const collect = async (source: AsyncIterable<Buffer>): Promise<void> => {
    for await (const chunk of source) {
      size += chunk.length
      if (size > maxBytes) {
        excess = new AgentToolError(
          "too_large",
          `El archivo supera el máximo de ${maxBytes / 1024 / 1024} MB.`,
        )
        throw excess
      }
      chunks.push(chunk)
    }
  }
  const encoding = (response.headers["content-encoding"] ?? "").trim().toLowerCase()
  try {
    if (encoding === "" || encoding === "identity") await pipeline(response, collect, { signal })
    else if (encoding === "gzip" || encoding === "br") {
      await pipeline(response, DECODERS[encoding](), collect, { signal })
    } else {
      response.destroy()
      throw new Error("unknown content encoding")
    }
  } catch (error) {
    throw excess ?? error
  }
  return Buffer.concat(chunks)
}

export function createDownload({
  resolve = (host) => lookup(host, { all: true }),
  isPublic = isPublicAddress,
  timeoutMs = TIMEOUT_MS,
}: DownloadOptions = {}): Download {
  async function publicAddresses({ hostname }: URL): Promise<readonly Address[]> {
    const host = hostname.replace(/^\[|\]$/g, "")
    const family = isIP(host)
    const addresses = family === 0 ? await resolve(host) : [{ address: host, family }]
    if (addresses.length === 0 || !addresses.every(({ address }) => isPublic(address))) {
      throw new AgentToolError(
        "blocked_address",
        "Esa dirección lleva a una red local o privada, y Aivora solo abre webs públicas.",
      )
    }
    return addresses
  }

  return async ({ url: address, accept, maxBytes }, requested) => {
    const signal = AbortSignal.any([requested, AbortSignal.timeout(timeoutMs)])
    try {
      let url = webUrl(address)
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        const addresses = await unlessAborted(publicAddresses(url), signal)
        const response = await open(url, addresses, accept, signal)
        const { statusCode = 0, headers } = response
        if (REDIRECTS.has(statusCode) && headers.location !== undefined) {
          response.destroy()
          url = webUrl(headers.location, url)
          continue
        }
        if (statusCode < 200 || statusCode > 299) {
          response.destroy()
          throw new AgentToolError(
            "web_unavailable",
            `La web respondió con el error ${statusCode}.`,
          )
        }
        const body = await read(response, maxBytes, signal)
        return { url: url.href, type: headers["content-type"] ?? "", body }
      }
      throw new AgentToolError("web_unavailable", "La web redirige demasiadas veces.")
    } catch (error) {
      requested.throwIfAborted()
      if (error instanceof AgentToolError) throw error
      throw new AgentToolError(
        "web_unavailable",
        signal.aborted ? "La web tardó demasiado en responder." : "No se pudo abrir esa dirección.",
      )
    }
  }
}
