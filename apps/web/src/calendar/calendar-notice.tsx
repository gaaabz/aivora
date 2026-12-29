import type { JSX } from "react"

import { Button } from "@/components/ui/button"

export interface CalendarNoticeProps {
  readonly noClients: boolean
  readonly noNetworks: boolean
  readonly noPieces: boolean
  readonly onShowClients: () => void
  readonly onShowNetworks: () => void
}

export function CalendarNotice({
  noClients,
  noNetworks,
  noPieces,
  onShowClients,
  onShowNetworks,
}: CalendarNoticeProps): JSX.Element | null {
  if (!noClients && !noNetworks && !noPieces) return null
  return (
    <div
      role="status"
      data-slot-name="calendar-notice"
      className="flex flex-none items-center gap-2 text-xs text-muted-foreground"
    >
      {noClients ? (
        <>
          <span>No has elegido ningún cliente.</span>
          <Button type="button" variant="outline" size="xs" onClick={onShowClients}>
            Ver todos los clientes
          </Button>
        </>
      ) : noPieces ? (
        <span>Todavía no hay piezas. Las piezas de los lotes de tus clientes aparecerán aquí.</span>
      ) : (
        <>
          <span>No has elegido ninguna red.</span>
          <Button type="button" variant="outline" size="xs" onClick={onShowNetworks}>
            Ver todas las redes
          </Button>
        </>
      )}
    </div>
  )
}
