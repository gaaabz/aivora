import {
  type BrowserBridge,
  type BrowserProfileOperation,
  type BrowserProfileOutcome,
  type BrowserProfileStatus,
  META_ORIGINS,
  TIKTOK_ORIGINS,
} from "@aivora/contracts"
import type { JSX } from "react"
import { useCallback, useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"

export type ConfirmableOperation = Extract<BrowserProfileOperation, "close_session" | "delete">

const CONFIRMATIONS: Readonly<
  Record<ConfirmableOperation, { readonly text: string; readonly action: string }>
> = {
  close_session: {
    text: "Se cerrará la sesión de este cliente en Facebook, Instagram, Meta Business Suite y TikTok en este equipo, y se perderá lo que esté a medio escribir. Tendrás que iniciar sesión otra vez.",
    action: "Cerrar sesión",
  },
  delete: {
    text: "Se borrarán la sesión, las cookies y todos los datos guardados del navegador de este cliente, y también su acceso guardado en Claves. Meta y TikTok quedarán desactivados. No se puede deshacer. Las cuentas y lo publicado no cambian.",
    action: "Borrar perfil",
  },
}

const NO_PROFILE_MESSAGE = "Esta ventana no puede acceder al navegador de los clientes."
const BUTTON_CLASS = "h-8 rounded-lg border-white/9 bg-transparent px-3 text-[#D4D4D8]"

export async function runProfile(
  bridge: BrowserBridge | undefined,
  clientId: string,
  operation: BrowserProfileOperation,
): Promise<BrowserProfileOutcome> {
  if (bridge?.profile === undefined) return { ok: false, message: NO_PROFILE_MESSAGE }
  try {
    return await bridge.profile({ operation, clientId })
  } catch {
    return { ok: false, message: "El navegador no respondió. Inténtalo de nuevo." }
  }
}

const SITES = [
  {
    name: "Meta",
    use: "Facebook e Instagram, para publicar y para guardar publicaciones en la marca.",
    origins: META_ORIGINS,
    field: "metaEnabled",
    enable: "enable_meta",
    disable: "disable_meta",
  },
  {
    name: "TikTok",
    use: "Solo para guardar publicaciones en la marca. Aivora no publica en TikTok.",
    origins: TIKTOK_ORIGINS,
    field: "tiktokEnabled",
    enable: "enable_tiktok",
    disable: "disable_tiktok",
  },
] as const

export interface ClientBrowserViewProps {
  readonly profile: BrowserProfileStatus | undefined
  readonly confirming: ConfirmableOperation | null
  readonly busy: boolean
  readonly error: string | undefined
  readonly onConfirming: (operation: ConfirmableOperation | null) => void
  readonly onRun: (operation: BrowserProfileOperation) => void
}

export function ClientBrowserView({
  profile,
  confirming,
  busy,
  error,
  onConfirming,
  onRun,
}: ClientBrowserViewProps): JSX.Element {
  const disabled = busy || profile === undefined || profile.restartNeeded
  return (
    <section
      aria-labelledby="client-browser-title"
      className="flex flex-col gap-3 border-t border-white/7 pt-4"
      data-slot-name="client-browser"
    >
      <div className="flex flex-col gap-1">
        <h3 id="client-browser-title" className="text-sm font-medium text-[#EDEDEF]">
          Navegador
        </h3>
        <p className="text-xs text-[#A1A1AA]">
          Este cliente tiene su propio navegador. Aivora guarda el acceso cifrado solo si dices que
          sí, y puedes borrarlo en Ajustes › Claves. Solo se abren los sitios que actives.
        </p>
      </div>
      {SITES.map(({ name, use, origins, field, enable, disable }) => {
        const enabled = profile?.[field] === true
        return (
          <div
            key={name}
            className="flex items-start gap-4 rounded-lg border border-white/7 px-4 py-3"
          >
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-sm text-[#EDEDEF]">{name}</span>
              <span className="text-xs text-[#A1A1AA]">{use}</span>
              <ul
                aria-label={`Sitios de ${name}`}
                className="mt-1 flex flex-col gap-1 font-mono text-[#A1A1AA] text-xs"
              >
                {origins.map((origin) => (
                  <li key={origin}>{origin}</li>
                ))}
              </ul>
            </div>
            <Switch
              aria-label={`Usar ${name}`}
              checked={enabled}
              disabled={disabled || confirming !== null}
              className="mt-1 flex-none data-[state=checked]:bg-brand data-[state=unchecked]:bg-[#3F3F46] dark:data-[state=unchecked]:bg-[#3F3F46]"
              onCheckedChange={() => onRun(enabled ? disable : enable)}
            />
          </div>
        )
      })}
      {profile?.restartNeeded === true ? (
        <p role="status" className="text-sm text-[#FCD34D]">
          Los datos ya se borraron. Reinicia Aivora para eliminar del disco lo que queda del perfil
          y poder usarlo de nuevo.
        </p>
      ) : null}
      {error === undefined ? null : (
        <p role="alert" className="text-sm text-[#FCA5A5]">
          {error}
        </p>
      )}
      {confirming === null ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            className={BUTTON_CLASS}
            onClick={() => onConfirming("close_session")}
          >
            Cerrar sesión…
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            className={BUTTON_CLASS}
            onClick={() => onConfirming("delete")}
          >
            Borrar perfil…
          </Button>
        </div>
      ) : (
        <fieldset
          aria-label={CONFIRMATIONS[confirming].action}
          aria-describedby="client-browser-confirm"
          className="flex flex-col gap-3 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-3"
        >
          <p id="client-browser-confirm" className="text-sm text-[#EDEDEF]">
            {CONFIRMATIONS[confirming].text}
          </p>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              autoFocus
              disabled={busy}
              className="h-8 rounded-lg px-3 text-[#D4D4D8]"
              onClick={() => onConfirming(null)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              className="h-8 rounded-lg px-3"
              onClick={() => onRun(confirming)}
            >
              {CONFIRMATIONS[confirming].action}
            </Button>
          </div>
        </fieldset>
      )}
    </section>
  )
}

export function ClientBrowser({ clientId }: { readonly clientId: string }): JSX.Element {
  const [profile, setProfile] = useState<BrowserProfileStatus | undefined>(undefined)
  const [confirming, setConfirming] = useState<ConfirmableOperation | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  const run = useCallback(
    async (operation: BrowserProfileOperation) => {
      setBusy(true)
      const outcome = await runProfile(window.aivora?.browser, clientId, operation)
      setBusy(false)
      setConfirming(null)
      setError(outcome.ok ? undefined : outcome.message)
      if (outcome.ok) setProfile(outcome.profile)
    },
    [clientId],
  )

  useEffect(() => {
    void run("status")
  }, [run])

  useEffect(() => {
    void window.aivora?.browser.setBounds?.(null).catch(() => undefined)
    return () => {
      window.dispatchEvent(new Event("resize"))
    }
  }, [])

  return (
    <ClientBrowserView
      profile={profile}
      confirming={confirming}
      busy={busy}
      error={error}
      onConfirming={setConfirming}
      onRun={(operation) => void run(operation)}
    />
  )
}
