import {
  type Client,
  isVaultPurpose,
  VAULT_LIMITS,
  VAULT_PURPOSES,
  type VaultCommand,
  type VaultEntry,
  type VaultPurpose,
} from "@aivora/contracts"
import type { FormEvent, JSX, ReactNode } from "react"
import { useId, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import { PURPOSE_LABELS, WHOLE_APP_LABEL } from "./vault-model"

const WHOLE_APP = "app:"

export type SaveSecret = (command: VaultCommand) => Promise<string | undefined>

export interface SecretFormProps {
  readonly clients: readonly Client[]
  readonly entry?: VaultEntry
  readonly pasted?: {
    readonly name: string
    readonly purpose: VaultPurpose
    readonly value: string
  }
  readonly submitLabel: string
  readonly onSave: SaveSecret
  readonly onSaved: () => void
  readonly children?: ReactNode
}

function Choice({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string
  readonly value: string
  readonly options: readonly { readonly value: string; readonly label: string }[]
  readonly onChange: (value: string) => void
}): JSX.Element {
  const id = useId()
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label className="text-sm" htmlFor={id}>
        {label}
      </Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-full min-w-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

export function SecretForm({
  clients,
  entry,
  pasted,
  submitLabel,
  onSave,
  onSaved,
  children,
}: SecretFormProps): JSX.Element {
  const id = useId()
  const [name, setName] = useState(pasted?.name ?? "")
  const [purpose, setPurpose] = useState<VaultPurpose>(pasted?.purpose ?? "media.google")
  const [owner, setOwner] = useState(WHOLE_APP)
  const [typed, setTyped] = useState("")
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const value = pasted?.value ?? typed

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    event.stopPropagation()
    if (saving) return
    setSaving(true)
    const failure = await onSave(
      entry === undefined
        ? {
            kind: "create",
            name,
            purpose,
            ...(owner === WHOLE_APP ? {} : { clientId: owner }),
            value,
          }
        : { kind: "replace", id: entry.id, value },
    )
    setSaving(false)
    setError(failure)
    if (failure === undefined) onSaved()
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex min-w-0 flex-col gap-4">
      {entry === undefined ? (
        <>
          <div className="flex flex-col gap-2">
            <Label className="text-sm" htmlFor={`${id}-name`}>
              Nombre
            </Label>
            <Input
              id={`${id}-name`}
              value={name}
              maxLength={VAULT_LIMITS.nameLength}
              autoComplete="off"
              placeholder="Google Gemini"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <Choice
            label="Para qué se usa"
            value={purpose}
            options={VAULT_PURPOSES.map((option) => ({
              value: option,
              label: PURPOSE_LABELS[option],
            }))}
            onChange={(next) => {
              if (isVaultPurpose(next)) setPurpose(next)
            }}
          />
          <Choice
            label="Dónde se usa"
            value={owner}
            options={[
              { value: WHOLE_APP, label: WHOLE_APP_LABEL },
              ...clients.map((client) => ({ value: client.id, label: client.name })),
            ]}
            onChange={setOwner}
          />
        </>
      ) : null}
      {pasted === undefined ? (
        <div className="flex flex-col gap-2">
          <Label className="text-sm" htmlFor={`${id}-value`}>
            Clave
          </Label>
          <Input
            id={`${id}-value`}
            type="password"
            value={typed}
            maxLength={VAULT_LIMITS.valueLength}
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${id}-help`}
            onChange={(event) => setTyped(event.target.value)}
          />
          <p id={`${id}-help`} className="m-0 text-xs text-(--ink-200)">
            Después de guardarla, Aivora no vuelve a mostrarla.
          </p>
        </div>
      ) : null}
      {error === undefined ? null : (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {children}
        <Button type="submit" disabled={saving || value.trim() === ""}>
          {submitLabel}
        </Button>
      </div>
    </form>
  )
}
