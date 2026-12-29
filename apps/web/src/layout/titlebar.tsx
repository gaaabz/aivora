import type { JSX } from "react"

import isotype from "@/assets/aivora-isotype.png"

export function Titlebar(): JSX.Element {
  return (
    <header
      className="flex shrink-0 phone:hidden border-b border-border select-none [-webkit-app-region:drag]"
      style={{ height: "var(--layout-titlebar)" }}
      data-slot-name="titlebar"
    >
      <div className="ml-[env(titlebar-area-x,0px)] flex w-[env(titlebar-area-width,100%)] items-center gap-2 px-4">
        <img src={isotype} alt="" draggable={false} className="block size-5 object-contain" />
        <span className="text-sm font-semibold tracking-tight">Aivora</span>
      </div>
    </header>
  )
}
