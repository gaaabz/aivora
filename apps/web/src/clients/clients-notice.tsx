import type { JSX } from "react"

import { Button } from "@/components/ui/button"

import type { Clients } from "./clients-context"

export const FIRST_CLIENT_LABEL = "Crear tu primer cliente"

export function ClientsNotice({
  status,
  clients,
  error,
  reload,
  openForm,
}: Clients): JSX.Element | null {
  if (status === "error") {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 text-sm text-[#FCA5A5]">
        <span>{error}</span>
        <Button type="button" variant="outline" size="xs" onClick={reload}>
          Reintentar
        </Button>
      </div>
    )
  }
  if (status === "loading" || clients.length > 0) return null
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => openForm()}>
      {FIRST_CLIENT_LABEL}
    </Button>
  )
}
