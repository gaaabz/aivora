import { ArrowUp, Sparkles } from "lucide-react"
import { type JSX, useId, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

export function TaskRequest({
  onRequest,
}: {
  readonly onRequest: (text: string) => void
}): JSX.Element {
  const hint = useId()
  const [text, setText] = useState("")
  const empty = text.trim() === ""
  return (
    <form
      className="flex flex-none flex-col gap-2 px-6 pt-2 pb-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!empty) onRequest(text)
      }}
    >
      <div className="flex items-center gap-2 rounded-2xl border border-line-3 bg-surface-input p-2 pl-4 focus-within:border-(--line-strong)">
        <Sparkles aria-hidden="true" className="size-4 shrink-0 text-(--ink-250)" />
        <Input
          aria-label="Pedir una tarea al agente"
          aria-describedby={hint}
          placeholder="Pídele al agente una tarea: «Recuérdame enviar el reporte el viernes»"
          value={text}
          onChange={(event) => setText(event.target.value)}
          className="h-8 border-0 bg-transparent px-1 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
        />
        <Button
          type="submit"
          variant="secondary"
          size="icon-sm"
          disabled={empty}
          aria-label="Llevar al chat"
        >
          <ArrowUp aria-hidden="true" />
        </Button>
      </div>
      <p id={hint} className="m-0 px-1 text-xs text-(--ink-250)">
        Se abre en un chat nuevo: elige el cliente y envíalo. También puedes pedirlo en el chat de
        cualquier cliente.
      </p>
    </form>
  )
}
