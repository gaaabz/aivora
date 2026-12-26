import { randomUUID } from "node:crypto"
import type { ImageFitResult } from "@aivora/contracts"
import type { BrowserChannelPort } from "../browser-channel.ts"
import type { PixelSize } from "./png.ts"

export const FIT_TIMEOUT_MS = 30_000

export type FitImage = (data: Buffer, size: PixelSize) => Promise<Buffer | undefined>

function isResult(message: unknown, id: string): message is ImageFitResult {
  if (typeof message !== "object" || message === null) return false
  const { type, id: answered } = message as Record<string, unknown>
  return type === "image.fitted" && answered === id
}

export function createImageFitter(
  port: BrowserChannelPort,
  timeoutMs: number = FIT_TIMEOUT_MS,
): FitImage {
  return (data, { width, height }) =>
    new Promise((resolve) => {
      const id = randomUUID()
      const settle = (result: Buffer | undefined): void => {
        clearTimeout(timer)
        release()
        resolve(result)
      }
      const timer = setTimeout(() => settle(undefined), timeoutMs)
      const release = port.onMessage((message) => {
        if (!isResult(message, id)) return
        settle(typeof message.data === "string" ? Buffer.from(message.data, "base64") : undefined)
      })
      try {
        port.send({ type: "image.fit", id, data: data.toString("base64"), width, height }, () =>
          settle(undefined),
        )
      } catch {
        settle(undefined)
      }
    })
}
