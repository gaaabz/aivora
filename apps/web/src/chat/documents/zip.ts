import { DocumentError } from "./document-messages"

const MEGABYTE = 1024 * 1024
const MAX_ENTRIES = 2000
const MAX_OPENED = 150 * MEGABYTE
const PIECE = 16 * 1024
const END = 0x06054b50
const ENTRY = 0x02014b50
const LOCAL = 0x04034b50
const END_LENGTH = 22
const LONGEST_COMMENT = 0xffff
const UTF8 = new TextDecoder("utf-8")

interface ZipEntry {
  readonly method: number
  readonly packed: number
  readonly at: number
}

function piecesOf(bytes: Uint8Array<ArrayBuffer>): ReadableStream<Uint8Array<ArrayBuffer>> {
  let at = 0
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) {
        controller.close()
        return
      }
      controller.enqueue(bytes.slice(at, at + PIECE))
      at += PIECE
    },
  })
}

export class Zip {
  readonly #bytes: Uint8Array<ArrayBuffer>
  readonly #view: DataView
  readonly #entries = new Map<string, ZipEntry>()
  #left = MAX_OPENED

  constructor(bytes: Uint8Array<ArrayBuffer>) {
    this.#bytes = bytes
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const end = this.#end()
    const count = this.#view.getUint16(end + 10, true)
    if (count > MAX_ENTRIES) throw new DocumentError("too_dense")
    let at = this.#view.getUint32(end + 16, true)
    for (let index = 0; index < count; index += 1) at = this.#readEntry(at)
  }

  #end(): number {
    const last = this.#bytes.length - END_LENGTH
    for (let at = last; at >= Math.max(0, last - LONGEST_COMMENT); at -= 1) {
      if (this.#view.getUint32(at, true) === END) return at
    }
    throw new DocumentError("damaged")
  }

  #readEntry(at: number): number {
    const view = this.#view
    if (view.getUint32(at, true) !== ENTRY) throw new DocumentError("damaged")
    if ((view.getUint16(at + 8, true) & 1) === 1) throw new DocumentError("locked")
    const nameEnd = at + 46 + view.getUint16(at + 28, true)
    this.#entries.set(UTF8.decode(this.#bytes.subarray(at + 46, nameEnd)), {
      method: view.getUint16(at + 10, true),
      packed: view.getUint32(at + 20, true),
      at: view.getUint32(at + 42, true),
    })
    return nameEnd + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }

  has(name: string): boolean {
    return this.#entries.has(name)
  }

  async read(name: string, most: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
    const entry = this.#entries.get(name)
    if (entry === undefined) return undefined
    const { method, packed, at } = entry
    if (this.#view.getUint32(at, true) !== LOCAL) throw new DocumentError("damaged")
    const start =
      at + 30 + this.#view.getUint16(at + 26, true) + this.#view.getUint16(at + 28, true)
    if (start + packed > this.#bytes.length) throw new DocumentError("damaged")
    const limit = Math.min(most, this.#left)
    const data = this.#bytes.subarray(start, start + packed)
    if (method !== 0 && method !== 8) throw new DocumentError("damaged")
    if (method === 0 && packed > limit) throw new DocumentError("too_dense")
    const opened = method === 0 ? data.slice() : await this.#inflate(data, limit)
    this.#left -= opened.length
    return opened
  }

  async #inflate(data: Uint8Array<ArrayBuffer>, limit: number): Promise<Uint8Array<ArrayBuffer>> {
    const reader = piecesOf(data).pipeThrough(new DecompressionStream("deflate-raw")).getReader()
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read().catch(() => {
        throw new DocumentError("damaged")
      })
      if (done) break
      size += value.length
      if (size > limit) {
        void reader.cancel().catch(() => undefined)
        throw new DocumentError("too_dense")
      }
      chunks.push(value)
    }
    const opened = new Uint8Array(size)
    let at = 0
    for (const chunk of chunks) {
      opened.set(chunk, at)
      at += chunk.length
    }
    return opened
  }
}
