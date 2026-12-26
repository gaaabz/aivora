import type { JSX } from "react"

import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

export interface LoteCopyProps {
  readonly id: string
  readonly copy: string
  readonly length: number
  readonly limit: number
  readonly onCopy: (copy: string) => void
}

export function LoteCopy({ id, copy, length, limit, onCopy }: LoteCopyProps): JSX.Element {
  const over = length > limit
  return (
    <div data-slot-name="lote-copy" className="flex flex-none flex-col gap-2">
      <div className="flex items-center justify-between">
        <label htmlFor={`lote-copy-${id}`} className="font-medium text-[#D4D4D8]">
          Copy
        </label>
        <span
          id={`lote-copy-count-${id}`}
          data-over-limit={over}
          className={cn("font-mono text-xs", over ? "text-danger" : "text-(--ink-250)")}
        >
          {`${length} / ${limit}`}
        </span>
      </div>
      <Textarea
        id={`lote-copy-${id}`}
        rows={6}
        value={copy}
        aria-invalid={over}
        aria-describedby={`lote-copy-count-${id}`}
        onChange={(event) => onCopy(event.target.value)}
        className="field-sizing-fixed resize-y rounded-[10px] border-white/8 bg-[#131315] px-3 py-3 text-sm text-[#E4E4E7] shadow-none focus-visible:border-white/30 focus-visible:ring-white/8 dark:bg-[#131315]"
      />
    </div>
  )
}
