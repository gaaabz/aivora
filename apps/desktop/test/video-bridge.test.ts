import { describe, expect, it } from "vitest"

import { createBridge } from "../src/bridge.ts"
import { VIDEO_STATUS_CHANNEL, VIDEO_SUITE_CHANNEL } from "../src/channels.ts"
import { createVideoClient } from "../src/video.ts"

const STATUS = {
  supported: true,
  install: { state: "absent" },
  ffmpeg: true,
  downloads: [],
  installedBytes: 1,
  jobs: [],
}

function clientWith(answer: () => Response) {
  const requests: { url: string; init: RequestInit | undefined }[] = []
  const client = createVideoClient({
    baseUrl: () => "http://127.0.0.1:1",
    token: () => "launch-token",
    origin: () => "http://localhost:5173",
    fetch: (async (url: URL | string, init?: RequestInit) => {
      requests.push({ url: String(url), init })
      return answer()
    }) as typeof fetch,
  })
  return { client, requests }
}

describe("the video bridge", () => {
  it("uses two fixed channels", async () => {
    const calls: unknown[][] = []
    const bridge = createBridge(async (...args) => void calls.push(args))
    await bridge.videoStatus()
    await bridge.changeVideoSuite("install")
    expect(calls).toEqual([[VIDEO_STATUS_CHANNEL], [VIDEO_SUITE_CHANNEL, "install"]])
  })

  it("asks the backend with this launch's bearer and the renderer origin", async () => {
    const { client, requests } = clientWith(() => Response.json(STATUS))
    await expect(client.status()).resolves.toEqual({ ok: true, status: STATUS })
    await expect(client.change("install")).resolves.toEqual({ ok: true, status: STATUS })
    expect(requests.map(({ init }) => init?.method)).toEqual(["GET", "POST"])
    expect(requests[1]).toMatchObject({
      url: "http://127.0.0.1:1/video",
      init: {
        body: '{"action":"install"}',
        headers: { authorization: "Bearer launch-token", origin: "http://localhost:5173" },
      },
    })
  })

  it("refuses an unknown action without a request and explains a failure", async () => {
    const { client, requests } = clientWith(() => new Response("no", { status: 500 }))
    await expect(client.change("approve")).resolves.toMatchObject({ ok: false })
    expect(requests).toHaveLength(0)
    await expect(client.status()).resolves.toMatchObject({ ok: false })
  })
})
