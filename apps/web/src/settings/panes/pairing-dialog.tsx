import {
  type Client,
  parseRemoteCommand,
  REMOTE_NAME_LENGTH,
  type RemoteCommand,
  type RemotePermission,
} from "@aivora/contracts"
import { type FormEvent, type JSX, useState } from "react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"

export const PERMISSIONS: Readonly<
  Record<RemotePermission, { readonly label: string; readonly desc: string }>
> = {
  device: {
    label: "Mi dispositivo",
    desc: "Entra a toda esta Aivora: chats, clientes y tareas. Puede pedir a los agentes que trabajen en esta PC, así que úsalo solo con equipos tuyos.",
  },
  person: {
    label: "Otra persona",
    desc: "Solo los clientes que elijas. Nunca ve tus chats. Por ahora solo ve sus nombres: compartir su contenido llegará más adelante.",
  },
}

const PERMISSION_IDS: readonly RemotePermission[] = ["device", "person"]

export interface PairingFormProps {
  readonly clients: readonly Client[]
  readonly initialPermission?: RemotePermission
  readonly onCreate: (command: RemoteCommand) => Promise<string | undefined>
  readonly onClose: () => void
}

export function PairingForm({
  clients,
  initialPermission = "device",
  onCreate,
  onClose,
}: PairingFormProps): JSX.Element {
  const [name, setName] = useState("")
  const [permission, setPermission] = useState<RemotePermission>(initialPermission)
  const [chosen, setChosen] = useState<readonly string[]>([])
  const [error, setError] = useState<string>()
  const [creating, setCreating] = useState(false)

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (creating) return
    const command = parseRemoteCommand({
      action: "create_code",
      name,
      permission,
      clients: permission === "person" ? chosen : [],
    })
    if (!command.ok) {
      setError(command.error)
      return
    }
    setCreating(true)
    const failure = await onCreate(command.value)
    setCreating(false)
    setError(failure)
    if (failure === undefined) onClose()
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <div>
        <label htmlFor="pairing-name" className="mb-1.5 block text-xs font-medium">
          Nombre
        </label>
        <Input
          id="pairing-name"
          value={name}
          maxLength={REMOTE_NAME_LENGTH}
          placeholder="Por ejemplo, Mi teléfono"
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1.5 text-xs font-medium">Permiso</legend>
        <div className="divide-y divide-white/6 rounded-lg border border-white/9">
          {PERMISSION_IDS.map((id) => (
            <label key={id} className="flex cursor-pointer items-start gap-3 px-3 py-2.5">
              <input
                type="radio"
                name="pairing-permission"
                value={id}
                checked={permission === id}
                onChange={() => setPermission(id)}
                className="mt-0.5 accent-brand"
              />
              <span className="min-w-0">
                <span className="block text-xs font-medium">{PERMISSIONS[id].label}</span>
                <span className="block text-xs leading-snug text-(--ink-250)">
                  {PERMISSIONS[id].desc}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {permission === "person" ? (
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium">Clientes</legend>
          {clients.length === 0 ? (
            <p className="m-0 text-xs text-(--ink-250)">Todavía no tienes clientes.</p>
          ) : (
            <div className="max-h-48 divide-y divide-white/6 overflow-y-auto rounded-lg border border-white/9">
              {clients.map((client) => {
                const id = `pairing-client-${client.id}`
                return (
                  <div key={client.id} className="flex items-center gap-3 px-3 py-2.5">
                    <Checkbox
                      id={id}
                      checked={chosen.includes(client.id)}
                      onCheckedChange={(checked) =>
                        setChosen((before) =>
                          checked === true
                            ? [...before, client.id]
                            : before.filter((one) => one !== client.id),
                        )
                      }
                    />
                    <label
                      htmlFor={id}
                      className="min-w-0 flex-1 cursor-pointer truncate text-xs font-medium"
                    >
                      {client.name}
                    </label>
                  </div>
                )
              })}
            </div>
          )}
        </fieldset>
      ) : null}
      {error === undefined ? null : (
        <p role="alert" className="m-0 text-sm text-[#FCA5A5]">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" size="sm" disabled={creating}>
          {creating ? "Creando…" : "Crear código"}
        </Button>
      </div>
    </form>
  )
}

export function PairingDialog({
  open,
  onOpenChange,
  ...form
}: {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
} & Omit<PairingFormProps, "onClose">): JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Vincular un dispositivo</DialogTitle>
          <DialogDescription>
            El código sirve una sola vez y vence a los 5 minutos.
          </DialogDescription>
        </DialogHeader>
        <PairingForm {...form} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}
