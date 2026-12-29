import type {
  Client,
  RemoteCode,
  RemoteCommand,
  RemoteDevice,
  RemoteStatus,
  RemoteTailscale,
} from "@aivora/contracts"
import { Check, Plus } from "lucide-react"
import { QRCodeSVG } from "qrcode.react"
import { type JSX, useState } from "react"

import { useClients } from "@/clients/clients-context"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

import { useRemote } from "../use-remote"
import { PairingDialog, PERMISSIONS } from "./pairing-dialog"
import { SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "./settings-section"

interface Help {
  readonly text: string
  readonly link?: { readonly label: string; readonly url: string }
}

const TAILSCALE_HELP: Readonly<Record<RemoteTailscale, Help>> = {
  ready: {
    text: "Abre Aivora a tus otros equipos con una dirección HTTPS privada de Tailscale. No se publica en internet.",
  },
  missing: {
    text: "Falta Tailscale, un programa gratuito. Instálalo en esta PC y en el otro equipo, e inicia sesión con la misma cuenta.",
    link: { label: "Descargar Tailscale", url: "https://tailscale.com/download" },
  },
  signed_out: { text: "Abre Tailscale en esta PC e inicia sesión." },
  stopped: { text: "Abre Tailscale en esta PC y conéctalo." },
  no_https: {
    text: "Falta activar los certificados HTTPS de tu red. En la página de DNS de Tailscale, activa MagicDNS y HTTPS Certificates.",
    link: { label: "Abrir la página de DNS", url: "https://login.tailscale.com/admin/dns" },
  },
  busy: {
    text: "Otro programa usa en Tailscale el puerto de Aivora. Apaga el acceso remoto y vuelve a activarlo para elegir otro; después tendrás que abrir la dirección nueva en tus dispositivos.",
  },
  failed: { text: "Tailscale no respondió como se esperaba. Aivora lo intentará de nuevo." },
}

function moment(iso: string): string {
  return new Date(iso).toLocaleString("es", { dateStyle: "medium", timeStyle: "short" })
}

function CopyButton({
  label,
  value,
}: {
  readonly label: string
  readonly value: string
}): JSX.Element {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      onClick={() => {
        void navigator.clipboard.writeText(value).then(
          () => setCopied(true),
          () => setCopied(false),
        )
      }}
    >
      {copied ? <Check aria-hidden="true" /> : null}
      {copied ? "Copiado" : label}
    </Button>
  )
}

function PendingCode({
  code,
  expiresAt,
  first,
  onCancel,
}: {
  readonly code: RemoteCode | undefined
  readonly expiresAt: string
  readonly first: boolean
  readonly onCancel: () => void
}): JSX.Element {
  const until = new Date(expiresAt).toLocaleTimeString("es", { timeStyle: "short" })
  return (
    <div>
      <SettingsRow
        first={first}
        title="Código para vincular"
        desc={
          code === undefined
            ? `Vence a las ${until}. Para verlo otra vez, crea uno nuevo.`
            : `Vence a las ${until} y sirve una sola vez. Escanéalo con la cámara del otro equipo, que debe tener Tailscale conectado.`
        }
      >
        <Button type="button" variant="outline" size="xs" onClick={onCancel}>
          Cancelar
        </Button>
      </SettingsRow>
      {code === undefined ? null : (
        <div className="mx-4 flex flex-col gap-4 border-t border-white/6 py-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 flex-1 flex-col items-start gap-3">
            <div className="flex w-full items-center gap-2 rounded-lg border border-white/9 bg-[#17171A] px-2.5 py-1.5">
              <code className="min-w-0 flex-1 truncate font-mono text-xs text-(--ink-250)">
                {code.url}
              </code>
              <CopyButton key={code.url} label="Copiar enlace" value={code.url} />
            </div>
            <p className="m-0 text-xs text-(--ink-250)">
              O abre <span className="font-mono break-all">{code.url.split("#")[0]}</span> en el
              otro equipo y escribe este código:
            </p>
            <div className="flex items-center gap-2">
              <code className="font-mono text-xl font-semibold tracking-widest">{code.code}</code>
              <CopyButton key={code.code} label="Copiar código" value={code.code} />
            </div>
          </div>
          <div className="w-fit shrink-0 self-center rounded-xl bg-white p-3 sm:self-start">
            <QRCodeSVG
              value={code.url}
              size={168}
              level="M"
              marginSize={1}
              title="Código QR para vincular otro equipo"
            />
          </div>
        </div>
      )}
    </div>
  )
}

function permissionText(device: RemoteDevice, clients: readonly Client[]): string {
  const { label } = PERMISSIONS[device.permission]
  if (device.permission === "device") return label
  const names = clients.flatMap(({ id, name }) => (device.clients.includes(id) ? [name] : []))
  return names.length === 0 ? label : `${label}: ${names.join(", ")}`
}

export interface DevicesPaneViewProps {
  readonly status: RemoteStatus | undefined
  readonly code: RemoteCode | undefined
  readonly clients: readonly Client[]
  readonly error: string | undefined
  readonly busy: boolean
  readonly onCreate: () => void
  readonly onRevoke: (device: RemoteDevice) => void
  readonly onChange: (command: RemoteCommand) => void
}

export function DevicesPaneView({
  status,
  code,
  clients,
  error,
  busy,
  onCreate,
  onRevoke,
  onChange,
}: DevicesPaneViewProps): JSX.Element {
  const help = status === undefined ? undefined : TAILSCALE_HELP[status.tailscale]
  const reachable = status?.enabled === true && status.address !== undefined
  return (
    <>
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-lg font-semibold">Dispositivos</h2>
        <span className="text-(--ink-250)">
          Entra a esta Aivora desde tu teléfono u otro equipo. La PC tiene que estar encendida y con
          Aivora abierta.
        </span>
      </div>
      {error === undefined ? null : (
        <p role="alert" className="m-0 text-sm wrap-anywhere text-[#FCA5A5]">
          {error}
        </p>
      )}
      {status === undefined || help === undefined ? null : (
        <>
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-4">
              <h3 className="text-base font-semibold">Dispositivos vinculados</h3>
              <Button type="button" size="xs" disabled={!reachable || busy} onClick={onCreate}>
                <Plus aria-hidden="true" />
                Vincular
              </Button>
            </div>
            <SettingsCard>
              {status.devices.map((device, index) => (
                <SettingsRow
                  key={device.id}
                  first={index === 0}
                  title={device.name}
                  desc={`${permissionText(device, clients)} · Último uso: ${moment(device.lastUsedAt)}`}
                >
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    aria-label={`Revocar ${device.name}`}
                    className="text-[#FCA5A5]"
                    onClick={() => onRevoke(device)}
                  >
                    Revocar
                  </Button>
                </SettingsRow>
              ))}
              {status.codeExpiresAt === undefined ? null : (
                <PendingCode
                  code={code}
                  expiresAt={status.codeExpiresAt}
                  first={status.devices.length === 0}
                  onCancel={() => onChange({ action: "cancel_code" })}
                />
              )}
              {status.devices.length > 0 || status.codeExpiresAt !== undefined ? null : (
                <p className="m-0 px-4 py-3 text-xs text-(--ink-250)">
                  {reachable
                    ? "Todavía no hay ningún dispositivo vinculado."
                    : "Para vincular un dispositivo, activa antes el acceso remoto."}
                </p>
              )}
            </SettingsCard>
          </section>
          <SettingsSection title="Esta PC">
            <SettingsCard>
              <SettingsRow
                first
                title="Acceso remoto con Tailscale"
                desc={reachable ? `Disponible en ${status.address}` : help.text}
              >
                {help.link === undefined ? null : (
                  <Button asChild variant="outline" size="xs">
                    <a href={help.link.url} target="_blank" rel="noreferrer">
                      {help.link.label}
                    </a>
                  </Button>
                )}
                <SettingsSwitch
                  label="Acceso remoto con Tailscale"
                  checked={status.enabled}
                  disabled={busy || (!status.enabled && status.tailscale !== "ready")}
                  onCheckedChange={(enabled) =>
                    onChange({ action: enabled ? "enable" : "disable" })
                  }
                />
              </SettingsRow>
            </SettingsCard>
          </SettingsSection>
        </>
      )}
    </>
  )
}

export function DevicesPane(): JSX.Element {
  const { clients } = useClients()
  const { status, code, error, busy, change } = useRemote()
  const [failure, setFailure] = useState<string>()
  const [pairing, setPairing] = useState(false)
  const [revoking, setRevoking] = useState<RemoteDevice>()
  const run = async (command: RemoteCommand): Promise<void> => {
    setFailure(await change(command))
  }
  return (
    <>
      <DevicesPaneView
        status={status}
        code={code}
        clients={clients}
        error={failure ?? error}
        busy={busy}
        onCreate={() => setPairing(true)}
        onRevoke={setRevoking}
        onChange={(command) => void run(command)}
      />
      <PairingDialog open={pairing} onOpenChange={setPairing} clients={clients} onCreate={change} />
      <Dialog
        open={revoking !== undefined}
        onOpenChange={(open) => (open ? undefined : setRevoking(undefined))}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>¿Revocar {revoking?.name}?</DialogTitle>
            <DialogDescription>
              Pierde el acceso al momento. Para volver a entrar necesitará un código nuevo.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setRevoking(undefined)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => {
                if (revoking !== undefined) void run({ action: "revoke", id: revoking.id })
                setRevoking(undefined)
              }}
            >
              Revocar
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
