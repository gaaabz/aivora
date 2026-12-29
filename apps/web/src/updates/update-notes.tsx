import { type AppUpdateState, RELEASES_URL } from "@aivora/contracts"
import { ExternalLinkIcon } from "lucide-react"
import type { JSX } from "react"

import { cn } from "@/lib/utils"

import { timeAgo } from "../settings/provider-status-model"
import { updateCardTitle } from "./update-model"

export function UpdateNotes({
  state,
  embedded = false,
}: {
  readonly state: AppUpdateState
  readonly embedded?: boolean
}): JSX.Element {
  const { version, releasedAt, notes } = state
  const age = timeAgo(releasedAt ?? undefined, Date.now())
  const more = notes.totalItems - notes.items.length
  return (
    <div
      className={cn(
        "flex min-h-0 flex-col text-left text-pretty",
        !embedded && "w-fit max-w-[min(24rem,calc(100vw-2rem))]",
      )}
    >
      <div className={cn("shrink-0", !embedded && "px-1")}>
        <div className="text-sm leading-5 font-medium">{updateCardTitle(state)}</div>
        <div className="mt-0.5 text-xs leading-4 text-muted-foreground">
          {age === undefined ? version : `${version} · ${age}`}
        </div>
        {state.message === null ? null : (
          <div className="mt-0.5 text-xs leading-4 text-[#FCA5A5]">{state.message}</div>
        )}
      </div>
      <div
        className={cn(
          "pt-3 pb-1",
          embedded
            ? "max-h-[min(28rem,calc(100vh-20rem))] overflow-y-auto"
            : "max-h-[min(28rem,calc(100vh-6rem))] min-h-0 overflow-y-auto px-1",
        )}
      >
        <h3 className="mb-2 text-xs leading-4 font-semibold text-foreground">Novedades</h3>
        <ul className="space-y-1.5 pl-4 text-xs leading-5 text-popover-foreground/90">
          {[...new Set(notes.items)].map((item) => (
            <li className="list-disc break-words" key={item}>
              {item}
            </li>
          ))}
        </ul>
        <a
          className="mt-1 inline-flex items-center gap-1 rounded-sm text-xs leading-5 text-muted-foreground underline-offset-2 transition-colors outline-none hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          href={`${RELEASES_URL}/tag/v${encodeURIComponent(version ?? "")}`}
          target="_blank"
          rel="noreferrer"
        >
          {more <= 0
            ? "Ver la versión en GitHub"
            : `${more} ${more === 1 ? "cambio" : "cambios"} más en GitHub`}
          <ExternalLinkIcon aria-hidden className="size-3 shrink-0" strokeWidth={2} />
        </a>
      </div>
    </div>
  )
}
