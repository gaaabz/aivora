import type {
  Client,
  VaultAccess,
  VaultCommand,
  VaultEntry,
  VaultSnapshot,
} from "@aivora/contracts"
import { MoreHorizontal, Plus, Trash2 } from "lucide-react"
import type { JSX } from "react"
import { useState } from "react"

import { NETWORK_NAMES } from "@/chat/network-tile"
import { useClients } from "@/clients/clients-context"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { type SaveSecret, SecretForm } from "@/vault/secret-form"
import { entryDescription, ownerLabel, useVault } from "@/vault/vault-model"

import { SettingsCard, SettingsRow, SettingsSection } from "./settings-section"

const STATE_LABELS: Readonly<Record<VaultEntry["state"], string>> = {
  unchecked: "Sin comprobar",
  works: "Funciona",
  unreadable: "Hay que volver a escribirla",
}

type Request =
  | { readonly kind: "create" }
  | { readonly kind: "replace" | "delete"; readonly entry: VaultEntry }
  | { readonly kind: "forget"; readonly access: VaultAccess }

export interface VaultPaneViewProps {
  readonly vault: VaultSnapshot | undefined
  readonly error: string | undefined
  readonly clients: readonly Client[]
  readonly onChange: SaveSecret
}

function EntryRow({
  entry,
  first,
  clients,
  onAsk,
  onConfirm,
}: {
  readonly entry: VaultEntry
  readonly first: boolean
  readonly clients: readonly Client[]
  readonly onAsk: (request: Request) => void
  readonly onConfirm: (works: boolean) => void
}): JSX.Element {
  const works = entry.state === "works"
  return (
    <SettingsRow first={first} title={entry.name} desc={entryDescription(entry, clients)}>
      <span
        className={cn(
          "max-w-36 flex-none text-right text-xs text-(--ink-200)",
          works && "text-success",
          entry.state === "unreadable" && "text-warning",
        )}
      >
        {STATE_LABELS[entry.state]}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Opciones de ${entry.name}`}
          >
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onAsk({ kind: "replace", entry })}>
            Sustituir
          </DropdownMenuItem>
          {entry.state === "unreadable" ? null : (
            <DropdownMenuItem onSelect={() => onConfirm(!works)}>
              {works ? "Marcar como sin comprobar" : "Ya la probé y funciona"}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem variant="destructive" onSelect={() => onAsk({ kind: "delete", entry })}>
            Borrar
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </SettingsRow>
  )
}

function AccessRow({
  access,
  first,
  clients,
  onForget,
}: {
  readonly access: VaultAccess
  readonly first: boolean
  readonly clients: readonly Client[]
  readonly onForget: () => void
}): JSX.Element {
  const name = NETWORK_NAMES[access.network]
  const owner = ownerLabel(access.clientId, clients)
  const changed = new Date(access.changedAt).toLocaleDateString("es", {
    day: "numeric",
    month: "short",
    year: "numeric",
  })
  return (
    <SettingsRow
      first={first}
      title={access.readable ? `${name} · ${access.account}` : name}
      desc={`${owner} · Guardado: ${changed}`}
    >
      {access.readable ? null : (
        <span className="max-w-36 flex-none text-right text-xs text-warning">
          No se puede leer. Inicia sesión para guardarlo otra vez.
        </span>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Borrar el acceso de ${name} de ${owner}`}
        onClick={onForget}
      >
        <Trash2 aria-hidden="true" />
      </Button>
    </SettingsRow>
  )
}

function DeleteSecret({
  id,
  onSave,
  onClose,
}: {
  readonly id: string
  readonly onSave: SaveSecret
  readonly onClose: () => void
}): JSX.Element {
  const [error, setError] = useState<string>()
  const remove = async (): Promise<void> => {
    const failure = await onSave({ kind: "delete", id })
    setError(failure)
    if (failure === undefined) onClose()
  }
  return (
    <>
      {error === undefined ? null : (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="button" variant="destructive" onClick={() => void remove()}>
          Borrar
        </Button>
      </div>
    </>
  )
}

function requestCopy(request: Request): { readonly title: string; readonly text: string } {
  switch (request.kind) {
    case "create":
      return { title: "Añadir clave", text: "Se guarda cifrada en este equipo." }
    case "replace":
      return {
        title: `Sustituir «${request.entry.name}»`,
        text: "La clave nueva ocupa el lugar de la anterior.",
      }
    case "delete":
      return {
        title: `¿Borrar «${request.entry.name}»?`,
        text: "Aivora no podrá recuperarla. La clave seguirá activa en el servicio que te la dio.",
      }
    case "forget":
      return {
        title: `¿Borrar el acceso de ${NETWORK_NAMES[request.access.network]}?`,
        text: "Aivora dejará de rellenarlo. La sesión que esté abierta en el navegador no se cierra.",
      }
  }
}

export function VaultPaneView({
  vault,
  error,
  clients,
  onChange,
}: VaultPaneViewProps): JSX.Element {
  const [request, setRequest] = useState<Request | null>(null)
  const [failure, setFailure] = useState<string>()
  const alert = failure ?? error
  const close = (): void => setRequest(null)
  const change = async (command: VaultCommand): Promise<void> => {
    setFailure(await onChange(command))
  }
  const copy = request === null ? undefined : requestCopy(request)
  return (
    <>
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-lg font-semibold">Claves</h2>
        <span className="text-(--ink-250)">
          Se guardan cifradas en este equipo. Los agentes no las ven. Claude y Codex usan su propio
          inicio de sesión.
        </span>
      </div>
      {alert === undefined ? null : (
        <p role="alert" className="m-0 text-sm text-destructive">
          {alert}
        </p>
      )}
      {vault?.damaged === true ? (
        <p role="status" className="m-0 text-sm text-warning">
          El archivo de claves estaba dañado. Aivora lo apartó sin borrarlo: tendrás que volver a
          escribir tus claves.
        </p>
      ) : null}
      {vault?.encryption === false ? (
        <p role="status" className="m-0 text-sm text-warning">
          Este equipo no ofrece un llavero seguro, así que Aivora no puede guardar ni usar claves,
          ni el acceso de las redes. En Linux, instala y desbloquea GNOME Keyring o KWallet y
          reinicia Aivora.
        </p>
      ) : null}
      {vault === undefined ? null : vault.entries.length === 0 ? (
        <p className="m-0 text-(--ink-200)">Todavía no hay claves guardadas.</p>
      ) : (
        <SettingsCard>
          {vault.entries.map((entry, index) => (
            <EntryRow
              key={entry.id}
              entry={entry}
              first={index === 0}
              clients={clients}
              onAsk={setRequest}
              onConfirm={(works) => void change({ kind: "confirm", id: entry.id, works })}
            />
          ))}
        </SettingsCard>
      )}
      {vault?.encryption === true ? (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          onClick={() => setRequest({ kind: "create" })}
        >
          <Plus aria-hidden="true" />
          Añadir clave
        </Button>
      ) : null}
      <SettingsSection title="Accesos de las redes">
        <span className="text-(--ink-250)">
          Aivora te pregunta si quieres guardarlo cuando inicias sesión en su navegador. Después lo
          rellena en la página oficial de esa red y tú pulsas entrar. Nadie ve la contraseña, ni los
          agentes.
        </span>
        {vault === undefined ? null : vault.accesses.length === 0 ? (
          <p className="m-0 text-(--ink-200)">Todavía no hay accesos guardados.</p>
        ) : (
          <SettingsCard>
            {vault.accesses.map((access, index) => (
              <AccessRow
                key={access.id}
                access={access}
                first={index === 0}
                clients={clients}
                onForget={() => setRequest({ kind: "forget", access })}
              />
            ))}
          </SettingsCard>
        )}
      </SettingsSection>
      <Dialog open={request !== null} onOpenChange={(open) => (open ? undefined : close())}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="pr-6 text-lg">{copy?.title}</DialogTitle>
            <DialogDescription className="text-sm">{copy?.text}</DialogDescription>
          </DialogHeader>
          {request === null ? null : request.kind === "delete" || request.kind === "forget" ? (
            <DeleteSecret
              id={request.kind === "forget" ? request.access.id : request.entry.id}
              onSave={onChange}
              onClose={close}
            />
          ) : (
            <SecretForm
              clients={clients}
              {...(request.kind === "replace" ? { entry: request.entry } : {})}
              submitLabel={request.kind === "replace" ? "Sustituir" : "Guardar"}
              onSave={onChange}
              onSaved={close}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

export function VaultPane(): JSX.Element {
  const { vault, error, change } = useVault()
  const { clients } = useClients()
  return <VaultPaneView vault={vault} error={error} clients={clients} onChange={change} />
}
