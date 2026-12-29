import type { JSX, ReactNode } from "react"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"

export function SettingsSection({
  title,
  children,
}: {
  readonly title: string
  readonly children: ReactNode
}): JSX.Element {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-base font-semibold">{title}</h3>
      {children}
    </section>
  )
}

export function SettingsCard({ children }: { readonly children: ReactNode }): JSX.Element {
  return <div className="rounded-xl border border-white/7 bg-[#121214]">{children}</div>
}

export function SettingsRow({
  title,
  desc,
  first,
  children,
}: {
  readonly title: ReactNode
  readonly desc: string
  readonly first: boolean
  readonly children: ReactNode
}): JSX.Element {
  return (
    <div className={cn("flex items-center gap-4 px-4 py-3", !first && "border-t border-white/6")}>
      <div className="flex flex-1 flex-col gap-1">
        <span className="font-medium text-[#EDEDEF]">{title}</span>
        <span className="text-xs text-(--ink-250)">{desc}</span>
      </div>
      {children}
    </div>
  )
}

export interface SettingsOption<T extends string> {
  readonly value: T
  readonly label: string
}

export function SettingsSelect<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string
  readonly value: T
  readonly options: readonly SettingsOption<T>[]
  readonly onChange: (value: T) => void
}): JSX.Element {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as T)}>
      <SelectTrigger
        aria-label={label}
        size="sm"
        className="h-8 min-w-36 flex-none justify-between rounded-[7px] border-white/9 bg-[#17171A] px-3 text-[#E4E4E7]"
      >
        <SelectValue>{options.find((option) => option.value === value)?.label}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function SettingsSwitch({
  label,
  checked,
  disabled = false,
  onCheckedChange,
}: {
  readonly label: string
  readonly checked: boolean
  readonly disabled?: boolean
  readonly onCheckedChange: (checked: boolean) => void
}): JSX.Element {
  return (
    <Switch
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onCheckedChange={onCheckedChange}
      className="flex-none data-[state=checked]:bg-brand data-[state=unchecked]:bg-[#3F3F46] dark:data-[state=unchecked]:bg-[#3F3F46]"
    />
  )
}
