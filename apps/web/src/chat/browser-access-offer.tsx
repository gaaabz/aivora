import type { BrowserAccessOffer, BrowserAccessOutcome } from "@aivora/contracts"
import { KeyRound } from "lucide-react"
import { type JSX, useEffect, useState } from "react"

import { Button } from "@/components/ui/button"

import type { BrowserPanel } from "./browser-toggle"
import { NETWORK_NAMES } from "./network-tile"

const BAR_CLASS =
  "flex shrink-0 flex-col gap-3 border-b border-line-subtle bg-surface-card px-4 py-3"

export function AccessOfferBar({
  offer: { network, account, saved },
  busy,
  onAnswer,
}: {
  readonly offer: BrowserAccessOffer
  readonly busy: boolean
  readonly onAnswer: (save: boolean) => void
}): JSX.Element {
  const name = NETWORK_NAMES[network]
  return (
    <section aria-label="Guardar el acceso" className={BAR_CLASS} data-slot-name="access-offer">
      <div role="status" className="flex items-start gap-3">
        <KeyRound strokeWidth={2} aria-hidden="true" className="mt-0.5 size-4 flex-none" />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="m-0 text-sm font-medium text-foreground">
            {saved ? `¿Actualizar el acceso de ${name}?` : `¿Guardar el acceso de ${name}?`}
          </p>
          <p className="m-0 text-xs text-(--ink-200)">
            Cuenta <span className="font-mono">{account}</span>, solo para este cliente. Se guarda
            cifrado en este equipo y los agentes no lo ven.
          </p>
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => onAnswer(false)}
        >
          Ahora no
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={busy}
          onClick={() => onAnswer(true)}
        >
          {saved ? "Actualizar" : "Guardar"}
        </Button>
      </div>
    </section>
  )
}

export function LiveAccessOffer({
  offer,
  onAnswer,
}: {
  readonly offer: BrowserAccessOffer | null
  readonly onAnswer: BrowserPanel["answerAccess"]
}): JSX.Element | null {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (offer !== null) setError(null)
  }, [offer])
  if (offer === null) {
    return error === null ? null : (
      <p role="alert" className={`${BAR_CLASS} m-0 text-sm text-destructive`}>
        {error}
      </p>
    )
  }
  const answer = async (save: boolean): Promise<void> => {
    setBusy(true)
    const { clientId, network } = offer
    const outcome: BrowserAccessOutcome | undefined = await onAnswer?.({ clientId, network, save })
    setBusy(false)
    if (outcome?.ok === false) setError(outcome.message)
  }
  return <AccessOfferBar offer={offer} busy={busy} onAnswer={(save) => void answer(save)} />
}
