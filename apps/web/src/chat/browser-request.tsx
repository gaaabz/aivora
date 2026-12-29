import type { BrowserRequest, SocialNetwork } from "@aivora/contracts"
import { MousePointer2, X } from "lucide-react"
import { type JSX, useState } from "react"

import { runProfile } from "@/clients/client-browser"
import { Button } from "@/components/ui/button"
import { isRemote } from "@/remote/only-on-computer"

import { NETWORK_NAMES } from "./network-tile"
import { readControlBridge } from "./session-control"

export function browserRequestText({ need, network }: Pick<BrowserRequest, "need" | "network">): {
  readonly title: string
  readonly detail: string
} {
  const name = NETWORK_NAMES[network]
  const group = network === "tiktok" ? "TikTok" : "Meta (Instagram y Facebook)"
  switch (need) {
    case "permission":
      return {
        title: `¿Permites abrir ${name}?`,
        detail: `Se activa ${group} en el navegador de este cliente. El agente solo mira: no publica, no comenta y no escribe.`,
      }
    case "sign_in":
      return {
        title: `Inicia sesión en ${name}`,
        detail:
          "Hazlo en el navegador de la derecha. Si guardaste el acceso, Aivora lo rellena y tú pulsas entrar. El agente no ve esa página y sigue solo en cuanto entres.",
      }
    case "captcha":
      return {
        title: `Completa la comprobación de ${name}`,
        detail:
          "Hazlo en el navegador de la derecha. El agente no ve esa página y sigue solo cuando termines.",
      }
    case "show":
      return {
        title: "El agente necesita que veas el navegador",
        detail:
          "Cierra los ajustes o el panel de publicación. El agente sigue solo en cuanto se vea.",
      }
  }
}

export interface BrowserRequestViewProps {
  readonly need: BrowserRequest["need"]
  readonly network: SocialNetwork
  readonly busy: boolean
  readonly error: string | null
  readonly remote?: boolean
  readonly onAllow: () => void
  readonly onDismiss: () => void
}

export function BrowserRequestView({
  need,
  network,
  busy,
  error,
  remote = false,
  onAllow,
  onDismiss,
}: BrowserRequestViewProps): JSX.Element {
  const { title, detail } = browserRequestText({ need, network })
  return (
    <section
      aria-label="Petición del navegador"
      className="flex flex-col gap-3 px-4 py-3"
      data-slot-name="browser-request"
    >
      <div role="status" className="flex flex-col gap-1">
        <p className="m-0 text-sm font-medium text-foreground">{title}</p>
        <p className="m-0 text-xs text-(--ink-200)">
          {remote
            ? "Hazlo en la PC donde corre Aivora. El agente sigue solo en cuanto termines."
            : detail}
        </p>
      </div>
      {error === null ? null : (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onDismiss}>
          {need === "permission" ? "Ahora no" : "Cancelar"}
        </Button>
        {need === "permission" && !remote ? (
          <Button type="button" size="sm" disabled={busy} onClick={onAllow}>
            {`Permitir ${NETWORK_NAMES[network]}`}
          </Button>
        ) : null}
      </div>
    </section>
  )
}

export function BrowserRequestCard({
  request: { need, clientId, network },
  busy,
  error,
  onDismiss,
}: {
  readonly request: BrowserRequest
  readonly busy: boolean
  readonly error: string | null
  readonly onDismiss: () => void
}): JSX.Element {
  const [allowing, setAllowing] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const allow = async (): Promise<void> => {
    setAllowing(true)
    setFailure(null)
    const outcome = await runProfile(
      window.aivora?.browser,
      clientId,
      network === "tiktok" ? "enable_tiktok" : "enable_meta",
    )
    if (outcome.ok) return
    setFailure(outcome.message)
    setAllowing(false)
  }
  return (
    <BrowserRequestView
      need={need}
      network={network}
      busy={busy || allowing}
      error={failure ?? error}
      remote={isRemote()}
      onAllow={() => void allow()}
      onDismiss={onDismiss}
    />
  )
}

export function AgentUseBar({
  stopping,
  onStop,
}: {
  readonly stopping: boolean
  readonly onStop: () => void
}): JSX.Element {
  return (
    <div
      className="flex shrink-0 items-center gap-3 border-b border-line-subtle bg-brand-tint px-4 py-2"
      data-slot-name="agent-use"
    >
      <MousePointer2 strokeWidth={2} aria-hidden="true" className="size-4 flex-none text-brand" />
      <div role="status" className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm text-foreground">El agente está usando el navegador</span>
        <span className="text-xs text-(--ink-200)">Solo mira. No publica ni escribe.</span>
      </div>
      <Button type="button" variant="outline" size="sm" disabled={stopping} onClick={onStop}>
        <X strokeWidth={2} aria-hidden="true" className="size-4" />
        {stopping ? "Deteniendo…" : "Detener"}
      </Button>
    </div>
  )
}

export function LiveAgentUse({ threadId }: { readonly threadId: string }): JSX.Element {
  const [stopping, setStopping] = useState(false)
  const stop = async (): Promise<void> => {
    setStopping(true)
    await readControlBridge(window.aivora)
      ?.interrupt(threadId)
      .catch(() => undefined)
    setStopping(false)
  }
  return <AgentUseBar stopping={stopping} onStop={() => void stop()} />
}
