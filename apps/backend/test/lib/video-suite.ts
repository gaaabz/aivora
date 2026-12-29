import { join } from "node:path"

import type { VideoSuite } from "../../src/videos/video-suite.ts"

export function fakeSuite(changes: Partial<VideoSuite> = {}): VideoSuite {
  return {
    version: "1.0.0",
    status: () => ({
      supported: true,
      install: { state: "installed" },
      partial: false,
      downloads: [{ name: "Motor", source: "example.test", bytes: 1 }],
      installedBytes: 1,
      browser: {
        supported: true,
        install: { state: "installed" },
        downloads: [{ name: "Navegador", source: "browser.test", bytes: 1 }],
        installedBytes: 1,
      },
      ffmpeg: {
        supported: true,
        install: { state: "installed" },
        downloads: [],
        installedBytes: 1,
      },
      speech: {
        supported: true,
        install: { state: "installed" },
        downloads: [],
        installedBytes: 1,
      },
    }),
    install: () => true,
    cancel: async () => undefined,
    tools: () => ({
      cli: "cli",
      gsap: import.meta.filename,
      browser: "browser",
      ffmpeg: "ffmpeg",
      ffprobe: "ffprobe",
    }),
    designTools: () => ({ browser: "browser", fonts: "fonts" }),
    ffmpegTools: () => ({ ffmpeg: "ffmpeg", ffprobe: "ffprobe" }),
    speechTools: () => ({
      cli: "whisper",
      model: "model",
      detector: "detector",
      font: join(import.meta.dirname, "missing.ttf"),
    }),
    ...changes,
  }
}
