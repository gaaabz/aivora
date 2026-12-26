import type { MemoryAction, MemoryStatus } from "@aivora/contracts"
import type { JSX } from "react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Progress } from "@/components/ui/progress"

import { engramAction, engramPlan } from "./engram-text"
import { useMemoryStatus } from "./memory-status"

export function asksForMemory({ state, task, checking }: MemoryStatus): boolean {
  return (state === "absent" && !checking) || (state === "working" && task === "install")
}

function followsMemory({ state }: MemoryStatus): boolean {
  return state === "absent" || state === "working"
}

export interface MemoryWelcomeViewProps {
  readonly status: MemoryStatus
  readonly error: string | undefined
  readonly onChange: (action: MemoryAction) => void
}

export function MemoryWelcomeView({
  status,
  error,
  onChange,
}: MemoryWelcomeViewProps): JSX.Element {
  const working = status.state === "working"
  const failure = error ?? status.error
  return (
    <>
      {working ? (
        <div className="flex flex-col gap-2">
          <div className="flex justify-between text-xs text-[#A1A1AA]">
            <span role="status">
              {status.percent === undefined ? "Preparando Engram…" : "Descargando Engram…"}
            </span>
            {status.percent === undefined ? null : <span>{`${status.percent} %`}</span>}
          </div>
          <Progress
            value={status.percent ?? 100}
            aria-label="Progreso de la instalación"
            className="h-2"
          />
        </div>
      ) : (
        <div className="flex flex-col gap-2 text-sm text-[#D4D4D8] [&>p:last-child]:text-xs [&>p:last-child]:text-[#A1A1AA]">
          {engramPlan(status).map((text) => (
            <p key={text} className="m-0">
              {text}
            </p>
          ))}
        </div>
      )}
      {failure === undefined ? null : (
        <p role="alert" className="m-0 text-sm wrap-anywhere text-[#FCA5A5]">
          {failure}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => onChange("decline")}>
          Ahora no
        </Button>
        {working ? null : (
          <Button type="button" onClick={() => onChange("install")}>
            {engramAction(status)}
          </Button>
        )}
      </div>
    </>
  )
}

export function MemoryWelcome(): JSX.Element | null {
  const { status, error, change } = useMemoryStatus(followsMemory)
  if (status === undefined || !asksForMemory(status)) return null
  return (
    <Dialog open>
      <DialogContent
        showCloseButton={false}
        className="gap-4 border-white/8 bg-[#0F0F11] sm:max-w-120"
      >
        <DialogTitle className="text-xl">Aivora puede recordar tu trabajo</DialogTitle>
        <DialogDescription className="text-sm text-[#D4D4D8]">
          La memoria guarda en este equipo lo importante de cada cliente, para que no tengas que
          repetirlo.
        </DialogDescription>
        <MemoryWelcomeView
          status={status}
          error={error}
          onChange={(action) => void change(action)}
        />
      </DialogContent>
    </Dialog>
  )
}
