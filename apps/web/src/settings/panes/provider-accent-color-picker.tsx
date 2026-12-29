import { validAccentColor } from "@aivora/contracts"
import type { JSX } from "react"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

export const ACCENT_COLOR_PRESETS: readonly string[] = [
  "#F2703A",
  "#EAB308",
  "#22C55E",
  "#06B6D4",
  "#3B82F6",
  "#A855F7",
  "#EC4899",
  "#EF4444",
]

export interface ProviderAccentColorPickerProps {
  readonly value?: string
  readonly required?: boolean
  readonly onChange: (color: string | undefined) => void
}

export function ProviderAccentColorPicker({
  value,
  required = false,
  onChange,
}: ProviderAccentColorPickerProps): JSX.Element {
  const current = validAccentColor(value)
  const [draft, setDraft] = useState(current ?? "")
  const shown = draft !== "" ? draft : (current ?? "")
  const commitHex = (raw: string): void => {
    const valid = validAccentColor(raw.trim())
    if (valid !== undefined) {
      setDraft(valid)
      onChange(valid)
    } else {
      setDraft(current ?? "")
    }
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      {ACCENT_COLOR_PRESETS.map((preset) => (
        <button
          key={preset}
          type="button"
          aria-label={`Color ${preset}`}
          aria-pressed={current?.toLowerCase() === preset.toLowerCase()}
          onClick={() => {
            setDraft(preset)
            onChange(preset)
          }}
          className={cn(
            "relative size-6 rounded-full border border-white/15 after:absolute after:-inset-1 outline-none focus-visible:ring-2 focus-visible:ring-ring",
            current?.toLowerCase() === preset.toLowerCase() && "ring-2 ring-white/70",
          )}
          style={{ background: preset }}
        />
      ))}
      <label
        className="relative size-8 cursor-pointer overflow-hidden rounded-full border border-dashed border-white/25 outline-none focus-within:ring-2 focus-within:ring-ring"
        title="Elegir color"
      >
        <input
          type="color"
          aria-label="Elegir color"
          value={current ?? "#F2703A"}
          onChange={(event) => {
            const next = event.target.value.toUpperCase()
            setDraft(next)
            onChange(next)
          }}
          className="absolute inset-0 cursor-pointer opacity-0"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "conic-gradient(#EF4444, #EAB308, #22C55E, #06B6D4, #3B82F6, #A855F7, #EF4444)",
            opacity: current === undefined ? 0.55 : 0,
          }}
        />
      </label>
      <Input
        value={shown}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={(event) => commitHex(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") commitHex(event.currentTarget.value)
        }}
        placeholder="#RRGGBB"
        aria-label="Color hexadecimal"
        spellCheck={false}
        className="h-8 w-28 rounded-lg border-white/10 bg-[#141416] px-3 font-mono text-[#EDEDEF]"
      />
      {required || current === undefined ? null : (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setDraft("")
            onChange(undefined)
          }}
          className="h-8 rounded-lg px-2 text-sm text-[#A1A1AA] hover:bg-[#17171A] hover:text-[#EDEDEF]"
        >
          Quitar color
        </Button>
      )}
    </span>
  )
}
