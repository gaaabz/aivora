export type DocumentKind = "pdf" | "word"

export type DocumentProblem =
  | "locked"
  | "damaged"
  | "empty"
  | "too_large"
  | "too_dense"
  | "old_word"
  | "slow"

export class DocumentError extends Error {
  readonly problem: DocumentProblem

  constructor(problem: DocumentProblem) {
    super(problem)
    this.problem = problem
  }
}

export interface DocumentRequest {
  readonly kind: DocumentKind
  readonly bytes: Uint8Array<ArrayBuffer>
}

export type DocumentMessage =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "picture"; readonly name: string; readonly blob: Blob }
  | { readonly type: "cut"; readonly text: string }
  | { readonly type: "done" }
  | { readonly type: "failed"; readonly problem: DocumentProblem }

export type Report = (message: DocumentMessage) => void

export const IMAGE_SKIPPED = "image-skipped"
export const TOO_MUCH_MEMORY = "the document needs too much memory"
