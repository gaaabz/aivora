import type { JSX } from "react"

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

import { ACCENTS, type ChatWidth, type Density, preferences, usePreferences } from "../preferences"
import {
  SettingsCard,
  type SettingsOption,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "./settings-section"

const DARK = { bg: "#141416", bar: "#2A2A2E", line: "#26262A" }

export const DENSITIES: readonly SettingsOption<Density>[] = [
  { value: "compact", label: "Compacta" },
  { value: "medium", label: "Media" },
  { value: "wide", label: "Amplia" },
]

export const CHAT_WIDTHS: readonly SettingsOption<ChatWidth>[] = [
  { value: "narrow", label: "Estrecho" },
  { value: "comfortable", label: "Cómodo" },
  { value: "wide", label: "Amplio" },
]

const IDLE_BORDER = "rgba(255,255,255,0.07)"

function DarkPreview({ accent }: { readonly accent: string }): JSX.Element {
  return (
    <div
      aria-hidden="true"
      className="flex h-21 w-full overflow-hidden rounded-[7px]"
      style={{ background: DARK.bg }}
    >
      <div
        className="flex w-[28%] flex-col gap-1 border-r px-2 py-2"
        style={{ borderColor: DARK.line }}
      >
        <div className="h-[5px] rounded-[3px]" style={{ background: DARK.bar }} />
        <div className="h-[5px] w-[70%] rounded-[3px]" style={{ background: DARK.bar }} />
        <div className="h-[5px] w-[80%] rounded-[3px]" style={{ background: DARK.bar }} />
      </div>
      <div className="flex flex-1 flex-col justify-between p-3">
        <div className="h-[5px] w-[60%] rounded-[3px]" style={{ background: DARK.bar }} />
        <div
          className="flex h-4 items-center justify-end rounded-[5px] border px-1"
          style={{ borderColor: DARK.line }}
        >
          <div className="size-2 rounded-[3px]" style={{ background: accent }} />
        </div>
      </div>
    </div>
  )
}

export function AppearancePane(): JSX.Element {
  const { accent, density, chatWidth } = usePreferences()

  return (
    <>
      <SettingsSection title="Modo">
        <div className="grid w-full grid-cols-3 gap-3">
          <div
            className="flex flex-col items-center gap-2 rounded-xl border-[1.5px] bg-[#121214] p-2 text-[#D4D4D8]"
            style={{ borderColor: accent }}
          >
            <DarkPreview accent={accent} />
            <span>Oscuro</span>
          </div>
        </div>
      </SettingsSection>
      <SettingsSection title="Color de acento">
        <ToggleGroup
          type="single"
          spacing={2.5}
          aria-label="Color de acento"
          value={accent}
          onValueChange={(color) => color !== "" && preferences.set({ accent: color })}
          className="flex-wrap"
        >
          {ACCENTS.map((item) => (
            <ToggleGroupItem
              key={item.color}
              value={item.color}
              className="h-11 gap-3 rounded-[10px] border-[1.5px] bg-[#121214] pr-4 pl-3 font-normal text-[#E4E4E7] hover:bg-[#121214] hover:text-[#E4E4E7] data-[state=on]:bg-[#121214] data-[state=on]:text-[#E4E4E7]"
              style={{ borderColor: accent === item.color ? item.color : IDLE_BORDER }}
            >
              <span
                aria-hidden="true"
                className="size-6 rounded-full"
                style={{ background: item.color }}
              />
              <span>{item.name}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </SettingsSection>
      <SettingsSection title="Interfaz">
        <SettingsCard>
          <SettingsRow title="Densidad" desc="Espacio entre elementos de listas y menús." first>
            <ToggleGroup
              type="single"
              aria-label="Densidad"
              value={density}
              onValueChange={(value) =>
                value !== "" && preferences.set({ density: value as Density })
              }
              className="rounded-lg border border-white/7 bg-[#17171A] p-1"
            >
              {DENSITIES.map((item) => (
                <ToggleGroupItem
                  key={item.value}
                  value={item.value}
                  className="h-8 rounded-md px-3 font-normal text-(--ink-250) data-[spacing=0]:rounded-md data-[state=on]:bg-[#2A2A2E] data-[state=on]:text-[#EDEDEF]"
                >
                  {item.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </SettingsRow>
          <SettingsRow
            title="Ancho del chat"
            desc="Cuánto crecen mensajes y composer en pantallas grandes."
            first={false}
          >
            <SettingsSelect
              label="Ancho del chat"
              value={chatWidth}
              options={CHAT_WIDTHS}
              onChange={(value) => preferences.set({ chatWidth: value })}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </>
  )
}
