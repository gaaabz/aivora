import { CLIENT_LIMITS } from "@aivora/contracts"
import type { JSX, ReactNode } from "react"

import { Input } from "@/components/ui/input"
import { ProviderAccentColorPicker } from "@/settings/panes/provider-accent-color-picker"

import type { ClientFields } from "./client-drafts"

export const DEFAULT_COLOR = "#F2703A"
export const LABEL_CLASS = "text-sm font-medium text-[#EDEDEF]"
export const FIELD_CLASS = "rounded-lg border-white/10 bg-[#141416] px-3 text-sm text-[#EDEDEF]"

export function Field({
  id,
  label,
  className = "",
  children,
}: {
  readonly id: string
  readonly label: string
  readonly className?: string
  readonly children: ReactNode
}): JSX.Element {
  return (
    <div className={`flex min-w-0 flex-col gap-2 ${className}`}>
      <label htmlFor={id} className={LABEL_CLASS}>
        {label}
      </label>
      {children}
    </div>
  )
}

export function FormError({ children }: { readonly children: string }): JSX.Element {
  return (
    <div
      role="alert"
      className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-sm text-[#FCA5A5]"
    >
      {children}
    </div>
  )
}

type Identity = Pick<ClientFields, "name" | "initials" | "color">

export function IdentityFields({
  name,
  initials,
  color,
  onChange,
}: Identity & { readonly onChange: (change: Partial<Identity>) => void }): JSX.Element {
  return (
    <>
      <div className="flex gap-3">
        <Field id="client-name" label="Nombre" className="flex-1">
          <Input
            id="client-name"
            value={name}
            maxLength={CLIENT_LIMITS.nameLength}
            onChange={(event) => onChange({ name: event.target.value })}
            className={FIELD_CLASS}
          />
        </Field>
        <Field id="client-initials" label="Iniciales" className="w-20">
          <Input
            id="client-initials"
            value={initials}
            maxLength={CLIENT_LIMITS.initialsLength}
            onChange={(event) => onChange({ initials: event.target.value })}
            className={FIELD_CLASS}
          />
        </Field>
      </div>
      <div className="flex flex-col gap-2">
        <span className={LABEL_CLASS}>Color</span>
        <ProviderAccentColorPicker
          value={color}
          required
          onChange={(next) => onChange({ color: next ?? DEFAULT_COLOR })}
        />
      </div>
    </>
  )
}
