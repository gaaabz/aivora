import { AlertTriangle, RefreshCw } from "lucide-react"
import { type JSX, useState, useSyncExternalStore } from "react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import { type ConnectionState, sharedConnection } from "./connection"

const COPY = {
  offline: {
    title: "Tu PC no responde",
    text: "Comprueba que está encendida, que Aivora está abierta y que Tailscale está conectado en los dos equipos.",
    action: "Reintentar",
  },
  outdated: {
    title: "Aivora se actualizó en tu PC",
    text: "Recarga para usar la versión nueva. Lo que escribiste sin enviar se borrará.",
    action: "Recargar",
  },
}

export interface ConnectionNoticeViewProps {
  readonly state: ConnectionState
  readonly busy: boolean
  readonly onAction: () => void
}

export function ConnectionNoticeView({
  state,
  busy,
  onAction,
}: ConnectionNoticeViewProps): JSX.Element {
  const copy = state === "connected" ? undefined : COPY[state]
  return (
    <div role="status" data-slot-name="connection-notice" className="shrink-0">
      {copy === undefined ? null : (
        <div className="flex items-start gap-3 border-b border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-500" />
          <div className="min-w-0 flex-1">
            <p className="m-0 font-medium text-foreground">{copy.title}</p>
            <p className="m-0 text-xs text-(--ink-200)">{copy.text}</p>
          </div>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onAction}>
            <RefreshCw aria-hidden="true" className={cn("size-3", busy && "animate-spin")} />
            {copy.action}
          </Button>
        </div>
      )}
    </div>
  )
}

const silent = (): (() => void) => () => undefined
const connected = (): ConnectionState => "connected"

export function ConnectionNotice(): JSX.Element | null {
  const connection = sharedConnection()
  const read = connection?.getSnapshot ?? connected
  const state = useSyncExternalStore(connection?.subscribe ?? silent, read, read)
  const [busy, setBusy] = useState(false)
  if (connection === undefined) return null
  return (
    <ConnectionNoticeView
      state={state}
      busy={busy}
      onAction={() => {
        if (state === "outdated") {
          location.reload()
          return
        }
        setBusy(true)
        void connection.check().finally(() => setBusy(false))
      }}
    />
  )
}
