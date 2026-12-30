import type { BrowserPageDialog } from "@aivora/contracts"
import type { WebContents } from "electron"
import { send } from "./browser-service.ts"

const MAX_MESSAGE_LENGTH = 500
const NATIVE_CANCEL = "-cancel-dialogs"

export function watchDialogs(
  contents: WebContents,
  onDialog: (dialog: BrowserPageDialog) => void,
): () => void {
  const session = contents.debugger
  let live = true

  async function answer({ type, message }: BrowserPageDialog): Promise<void> {
    if (!live || contents.isDestroyed()) return
    onDialog({ type, message: message.slice(0, MAX_MESSAGE_LENGTH) })
    const answered = send(contents, "Page.handleJavaScriptDialog", { accept: type === "alert" })
    contents.emit(NATIVE_CANCEL)
    await answered
  }

  const listener = (_event: unknown, method: string, params: unknown): void => {
    if (method !== "Page.javascriptDialogOpening") return
    setImmediate(() => void answer(params as BrowserPageDialog).catch(() => undefined))
  }

  session.on("message", listener)
  void send(contents, "Page.enable").catch(() => undefined)

  return () => {
    if (!live) return
    live = false
    if (!contents.isDestroyed()) session.off("message", listener)
  }
}
