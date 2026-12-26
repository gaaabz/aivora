import { DocumentError, type DocumentMessage, type DocumentRequest } from "./document-messages"
import { readPdf } from "./read-pdf"
import { readWord } from "./read-word"

function report(message: DocumentMessage): void {
  self.postMessage(message)
}

self.onmessage = async ({ data }: MessageEvent<DocumentRequest>) => {
  try {
    await (data.kind === "pdf" ? readPdf : readWord)(data.bytes, report)
    report({ type: "done" })
  } catch (error) {
    report({
      type: "failed",
      problem: error instanceof DocumentError ? error.problem : "damaged",
    })
  }
}
