import { IMAGE_SKIPPED, TOO_MUCH_MEMORY } from "./document-messages"

const MOST_BYTES = 128 * 1024 * 1024
const SKIPPED = new RegExp(
  `exceeded maximum allowed size|Unable to decode image|${TOO_MUCH_MEMORY}`,
)

globalThis.Uint8Array = new Proxy(Uint8Array, {
  construct(target, args, self) {
    if (typeof args[0] === "number" && args[0] > MOST_BYTES) throw new RangeError(TOO_MUCH_MEMORY)
    return Reflect.construct(target, args, self)
  },
})
Reflect.deleteProperty(globalThis, "DecompressionStream")

console.warn = (text: unknown) => {
  if (SKIPPED.test(String(text))) self.postMessage(IMAGE_SKIPPED)
}
