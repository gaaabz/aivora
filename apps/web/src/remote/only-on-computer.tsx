import type { MediaBridge } from "@aivora/contracts"
import type { JSX } from "react"

export function isRemote(): boolean {
  const { aivora } = globalThis as { aivora?: Partial<MediaBridge> }
  return typeof aivora?.mediaUrl === "function"
}

export function OnlyOnComputer({ title }: { readonly title: string }): JSX.Element {
  return (
    <section className="flex flex-col gap-1" data-slot-name="only-on-computer">
      <h3 className="m-0 text-base font-semibold">{title}</h3>
      <p className="m-0 text-sm text-(--ink-250)">
        Esto solo se puede ver y cambiar en la PC donde corre Aivora.
      </p>
    </section>
  )
}
