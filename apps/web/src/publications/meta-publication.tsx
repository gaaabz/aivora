import {
  type MetaOutcome,
  type Piece,
  type PublicationEvidence,
  publicationAccount,
  publicationMode,
  publicationProblem,
} from "@aivora/contracts"
import { type JSX, useState } from "react"

import { useClients } from "@/clients/clients-context"
import { Button } from "@/components/ui/button"
import { useLotes } from "@/lotes/lotes-context"

import { usePublications } from "./publications-context"
import { lastPublication } from "./publications-store"

const RESOLUTIONS: readonly {
  readonly outcome: MetaOutcome | "failed"
  readonly label: string
}[] = [
  { outcome: "published", label: "Se publicó" },
  { outcome: "scheduled_in_meta", label: "Quedó programada en Meta" },
  { outcome: "failed", label: "No se publicó" },
]

export function Evidence({ evidence }: { readonly evidence: PublicationEvidence }): JSX.Element {
  return (
    <div className="flex flex-col gap-1 text-[#D4D4D8] text-sm" data-slot-name="meta-evidence">
      <span>{`Respuesta de Meta: ${evidence.text}`}</span>
      {evidence.link === undefined ? null : (
        <a
          href={evidence.link}
          target="_blank"
          rel="noreferrer"
          className="break-all text-[#93C5FD] underline underline-offset-2"
        >
          {evidence.link}
        </a>
      )}
    </div>
  )
}

export interface MetaPublicationProps {
  readonly piece: Piece
  readonly onStarted?: () => void
}

export function MetaPublication({ piece, onStarted }: MetaPublicationProps): JSX.Element | null {
  const { clients } = useClients()
  const { change: changeLote } = useLotes()
  const { publications, shown, change } = usePublications()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const { status, network, evidence, id: pieceId, revision } = piece
  const running = shown?.status === "running"

  const run = async (action: Promise<string | undefined>): Promise<string | undefined> => {
    setBusy(true)
    const failure = await action
    setBusy(false)
    setError(failure)
    return failure
  }
  const notice =
    error === undefined ? null : (
      <p role="alert" className="m-0 text-[#FCA5A5] text-sm">
        {error}
      </p>
    )

  if (evidence !== undefined) return <Evidence evidence={evidence} />

  if (status === "doubtful") {
    if (running && shown?.pieceId === pieceId) return null
    const resolve = async (outcome: MetaOutcome | "failed"): Promise<string | undefined> => {
      const answer = await changeLote({ kind: "resolve", pieceId, revision, outcome })
      return answer.ok ? undefined : answer.refusal.message
    }
    return (
      <div className="flex flex-col gap-2" data-slot-name="meta-resolve">
        <span className="font-medium text-[#EDEDEF] text-sm">¿Qué ves en Meta?</span>
        {RESOLUTIONS.map(({ outcome, label }) => (
          <Button
            key={outcome}
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void run(resolve(outcome))}
          >
            {label}
          </Button>
        ))}
        {notice}
      </div>
    )
  }

  if (status !== "scheduled" || (network !== "facebook" && network !== "instagram")) return null

  const client = clients.find((candidate) => candidate.id === piece.clientId)
  const mode = publicationMode(piece, Date.now())
  const account = publicationAccount(network, client)
  const problem =
    publicationProblem(piece, client) ?? (running ? "Ya hay una publicación en marcha." : undefined)
  const last = lastPublication(publications, pieceId)
  const start = async (): Promise<void> => {
    setBusy(true)
    await window.aivora?.browser.close().catch(() => undefined)
    const failure = await run(change({ kind: "start", pieceId, revision, mode }))
    if (failure === undefined) onStarted?.()
  }

  return (
    <div className="flex flex-col gap-2" data-slot-name="meta-publish">
      {last?.revision === revision && last.reason !== undefined ? (
        <p className="m-0 text-[#FBBF24] text-xs">{`Último intento: ${last.reason}`}</p>
      ) : null}
      <Button disabled={busy || problem !== undefined} onClick={() => void start()}>
        {mode === "schedule" ? "Programar en Meta" : "Publicar ahora en Meta"}
      </Button>
      <p className="m-0 text-[#A1A1AA] text-xs">
        {problem ??
          `Un agente usará ${account === undefined ? "la página que elijas" : `la cuenta «${account}»`} en el navegador, a la vista. Puedes detenerlo cuando quieras.`}
      </p>
      {problem === undefined && client?.metaPageName === undefined ? (
        <p className="m-0 text-[#A1A1AA] text-xs">
          Antes te pedirá elegir en Meta la página de este cliente. Solo hace falta una vez.
        </p>
      ) : null}
      {notice}
    </div>
  )
}
