import type { AppUpdateState } from "@aivora/contracts"
import { CheckIcon, DownloadIcon, RefreshCwIcon, RotateCwIcon } from "lucide-react"
import type { JSX } from "react"

import { cn } from "@/lib/utils"

const PROGRESS_RADIUS = 14
const PROGRESS_LENGTH = 2 * Math.PI * PROGRESS_RADIUS

function AvailableIcon(): JSX.Element {
  return (
    <span className="relative grid size-4 place-items-center">
      <DownloadIcon className="size-4" />
      <span
        aria-hidden="true"
        className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-current ring-2 ring-surface-control"
      />
    </span>
  )
}

function DownloadingIcon({ percent }: { readonly percent: number }): JSX.Element {
  return (
    <span className="relative grid size-8 place-items-center">
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 size-full -rotate-90"
        viewBox="0 0 32 32"
      >
        <circle
          cx="16"
          cy="16"
          r={PROGRESS_RADIUS}
          fill="none"
          className="stroke-current/22"
          strokeWidth="1.5"
        />
        <circle
          cx="16"
          cy="16"
          r={PROGRESS_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeDasharray={PROGRESS_LENGTH}
          strokeDashoffset={PROGRESS_LENGTH * (1 - Math.min(100, Math.max(0, percent)) / 100)}
          strokeLinecap="round"
          strokeWidth="1.5"
          className="transition-[stroke-dashoffset] duration-300 ease-out motion-reduce:transition-none"
        />
      </svg>
      <DownloadIcon className="size-4" />
    </span>
  )
}

function DownloadedIcon(): JSX.Element {
  return (
    <span className="relative grid size-4 place-items-center">
      <RotateCwIcon className="size-4 [&>path:first-child]:[stroke-dasharray:100] [&>path:first-child]:[stroke-dashoffset:-15]" />
      <span className="absolute -right-1 -bottom-1 grid size-2.5 place-items-center rounded-full bg-foreground text-background">
        <CheckIcon className="size-2" strokeWidth={3} />
      </span>
    </span>
  )
}

export function UpdateIcon({
  status,
  downloadPercent,
}: Pick<AppUpdateState, "status" | "downloadPercent">): JSX.Element {
  if (status === "available") return <AvailableIcon />
  if (status === "downloading") return <DownloadingIcon percent={downloadPercent ?? 0} />
  if (status === "downloaded") return <DownloadedIcon />
  return (
    <RefreshCwIcon
      className={cn("size-4", status === "checking" && "animate-spin motion-reduce:animate-none")}
    />
  )
}
