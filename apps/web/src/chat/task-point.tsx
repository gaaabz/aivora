import type { TurnItem } from "@aivora/contracts"
import { type JSX, useEffect, useRef } from "react"
import { useStickToBottomContext } from "use-stick-to-bottom"

import type { ProviderRow } from "./model/rows"

export function rowOfRun(
  rows: readonly ProviderRow[],
  items: readonly TurnItem[],
  runId: string | null,
): string | undefined {
  if (runId === null) return undefined
  const ids = new Set(items.filter((item) => item.runId === runId).map((item) => item.id))
  return rows.find(
    (row) =>
      ids.has(row.id) ||
      (row.kind === "provider-work-group" && row.entries.some((entry) => ids.has(entry.id))),
  )?.id
}

export function TaskPoint(): JSX.Element {
  const { stopScroll } = useStickToBottomContext()
  const ref = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    stopScroll()
    ref.current?.scrollIntoView({ block: "start" })
    ref.current?.focus({ preventScroll: true })
  }, [stopScroll])
  return (
    <p
      ref={ref}
      tabIndex={-1}
      data-slot-name="task-point"
      className="m-0 flex scroll-mt-4 items-center gap-3 text-xs text-brand outline-none after:h-px after:flex-1 after:bg-brand/40"
    >
      El cambio de la tarea se hizo en este turno
    </p>
  )
}
