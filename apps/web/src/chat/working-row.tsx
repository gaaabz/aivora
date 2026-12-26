import { BrainIcon } from "lucide-react"
import { useReducedMotion } from "motion/react"
import { type JSX, useEffect, useState } from "react"

import { Shimmer } from "@/components/ai-elements/shimmer"

import { formatDuration } from "./provider-state"

export function elapsedLabel(since: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000))
  return seconds < 60 ? `${seconds} s` : formatDuration(seconds * 1000)
}

function Elapsed({ since }: { readonly since: string }): JSX.Element {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <>{elapsedLabel(since, now)}</>
}

export function WorkingRow({ since }: { readonly since: string }): JSX.Element {
  const reduced = useReducedMotion() === true
  return (
    <div data-slot-name="working" className="flex flex-col gap-3 text-sm text-(--ink-200)">
      <div
        role="timer"
        aria-live="off"
        className="border-b border-line-1 px-1 pt-1 pb-2 leading-6 tabular-nums"
      >
        Trabajando durante <Elapsed since={since} />
      </div>
      <div className="flex min-h-6 items-center gap-2">
        <BrainIcon aria-hidden="true" strokeWidth={1.7} className="size-4 flex-none" />
        {reduced ? (
          <span>Pensando</span>
        ) : (
          <Shimmer as="span" className="[--color-background:var(--ink-50)]">
            Pensando
          </Shimmer>
        )}
      </div>
    </div>
  )
}
