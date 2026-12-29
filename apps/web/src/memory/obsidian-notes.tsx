import type { MemoryStatus } from "@aivora/contracts"
import type { FormEvent, JSX } from "react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@/settings/panes/settings-section"

export interface ObsidianNotesProps {
  readonly status: MemoryStatus
  readonly onFolder: (folder: string | null) => Promise<string | undefined>
}

export function ObsidianNotes({ status, onFolder }: ObsidianNotesProps): JSX.Element {
  const { obsidianFolder, obsidianError } = status
  const [open, setOpen] = useState(obsidianFolder !== undefined)
  const [folder, setFolder] = useState(obsidianFolder ?? "")
  const [failure, setFailure] = useState<string>()
  const [saving, setSaving] = useState(false)

  const choose = async (next: string | null): Promise<void> => {
    setSaving(true)
    setFailure(await onFolder(next))
    setSaving(false)
  }

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    void choose(folder.trim())
  }

  const problem = failure ?? obsidianError
  return (
    <SettingsSection title="Obsidian">
      <SettingsCard>
        <SettingsRow
          first
          title="Copiar los recuerdos en Obsidian"
          desc="Opcional. Guarda notas que puedes leer, con los recuerdos de todos los clientes. Si lo desactivas, las notas que ya existen se quedan."
        >
          <SettingsSwitch
            label="Copiar los recuerdos en Obsidian"
            checked={open}
            onCheckedChange={(checked) => {
              setOpen(checked)
              setFailure(undefined)
              if (!checked && obsidianFolder !== undefined) void choose(null)
            }}
          />
        </SettingsRow>
        {open ? (
          <form onSubmit={submit} className="flex flex-col gap-2 border-t border-white/6 px-4 py-4">
            <label htmlFor="obsidian-folder" className="font-medium text-[#EDEDEF]">
              Carpeta de Obsidian
            </label>
            <div className="flex gap-2">
              <Input
                id="obsidian-folder"
                value={folder}
                spellCheck={false}
                placeholder="Ruta completa de una carpeta que ya exista"
                onChange={(event) => setFolder(event.target.value)}
                className="h-8 rounded-lg border-white/10 bg-[#141416] px-3 font-mono text-sm text-[#EDEDEF]"
              />
              <Button
                type="submit"
                variant="outline"
                size="sm"
                disabled={saving || folder.trim() === "" || folder.trim() === obsidianFolder}
              >
                Guardar
              </Button>
            </div>
            <span className="text-xs text-[#A1A1AA]">
              {obsidianFolder === undefined
                ? "Aivora escribe solo en una subcarpeta llamada «engram»."
                : "Activado. Aivora escribe solo en la subcarpeta «engram»."}
            </span>
          </form>
        ) : null}
        {problem === undefined ? null : (
          <p role="alert" className="m-0 px-4 pb-4 text-sm wrap-anywhere text-[#FCA5A5]">
            {problem}
          </p>
        )}
      </SettingsCard>
    </SettingsSection>
  )
}
