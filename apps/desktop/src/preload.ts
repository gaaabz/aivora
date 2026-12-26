import { contextBridge, ipcRenderer } from "electron"
import { createBridge } from "./bridge.ts"

/**
 * The whole preload surface: the loopback configuration of this launch (base URL plus bearer), the
 * embedded browser's three methods (S5 a), following a live session — subscription and unsubscribe
 * — and sending one prompt. No `ipcRenderer` passthrough, no channel argument from the renderer, no
 * generic `send`, no Node built-ins.
 *
 * The bridge itself is `./bridge.ts`, which is where its shape is asserted; this file only hands it
 * to the window, with the one invoker and the one listener that exist. The listener is a fixed
 * channel main pushes on, so a frame reaches the window without the window ever naming a channel.
 */
contextBridge.exposeInMainWorld(
  "aivora",
  createBridge(
    (channel, ...args) => ipcRenderer.invoke(channel, ...args),
    (channel, handler) => {
      const listener = (_event: unknown, payload: unknown): void => {
        handler(payload)
      }
      ipcRenderer.on(channel, listener)
      return () => {
        ipcRenderer.removeListener(channel, listener)
      }
    },
    () => {
      const view = globalThis as { innerWidth?: number; innerHeight?: number }
      return { width: view.innerWidth ?? 0, height: view.innerHeight ?? 0 }
    },
  ),
)
