import { BrainIcon, ChevronRightIcon } from "lucide-react"
import { useReducedMotion } from "motion/react"
import { type JSX, useEffect, useState } from "react"

import { Shimmer } from "@/components/ai-elements/shimmer"
import { cn } from "@/lib/utils"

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

export function ActivityLabel({
  active,
  children,
}: {
  readonly active: boolean
  readonly children: string
}): JSX.Element {
  const reduced = useReducedMotion() === true
  return (
    <span
      data-slot-name={active ? "activity" : undefined}
      className={cn("min-w-0", active && !reduced ? null : "truncate")}
    >
      {active && !reduced ? (
        <Shimmer
          as="span"
          spread={Math.min(2, 100 / children.length)}
          className="block truncate [--color-background:var(--ink-50)]"
        >
          {children}
        </Shimmer>
      ) : (
        children
      )}
    </span>
  )
}

export function ThinkingLine(): JSX.Element {
  return (
    <div
      data-slot-name="working"
      className="-mx-1 flex min-h-8 w-[calc(100%+0.5rem)] items-center gap-3 border-b border-transparent px-1 text-sm text-(--ink-250)"
    >
      <BrainIcon aria-hidden="true" strokeWidth={1.7} className="size-4 flex-none" />
      <ActivityLabel active>Pensando</ActivityLabel>
    </div>
  )
}

export function TurnHeader({
  label,
  since,
  open = false,
  onToggle,
}: {
  readonly label: string
  readonly since?: string | null | undefined
  readonly open?: boolean
  readonly onToggle?: (() => void) | undefined
}): JSX.Element {
  return (
    <div
      data-slot-name="turn-header"
      className="border-b border-line-1 pt-1 pb-2 text-sm leading-6 text-(--ink-200) tabular-nums"
    >
      {since !== undefined ? (
        <div role="timer" aria-live="off" className="h-6 px-1">
          {label}
          {since === null ? null : (
            <>
              {" durante "}
              <Elapsed since={since} />
            </>
          )}
        </div>
      ) : onToggle === undefined ? (
        <div className="h-6 px-1">{label}</div>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex h-6 cursor-pointer items-center gap-1 rounded-md px-1 outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label}
          <ChevronRightIcon
            aria-hidden="true"
            className={cn("size-3.5 flex-none", open && "rotate-90")}
          />
        </button>
      )}
    </div>
  )
}

export function WorkingRow({ since }: { readonly since: string }): JSX.Element {
  return (
    <div className="flex flex-col gap-3">
      <TurnHeader label="Trabajando" since={since} />
      <ThinkingLine />
    </div>
  )
}
