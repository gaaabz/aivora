import { CLIENT_LIMITS, type Client } from "@aivora/contracts"
import { type FormEvent, type JSX, useEffect, useId, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { ClientMemory } from "@/memory/client-memory"
import { isRemote, OnlyOnComputer } from "@/remote/only-on-computer"
import { CLIENT_SECTIONS, type ClientSectionId } from "@/settings/settings-nav"

import { BrandButton } from "./brand/brand-dialog"
import { ClientAvatar } from "./client-avatar"
import { ClientBrowser } from "./client-browser"
import { submitClient } from "./client-dialog"
import {
  type ClientEdits,
  discardClient,
  draftOf,
  editClient,
  fieldsOf,
  hasEdits,
  settleClient,
  unfinishedSections,
  useClientWork,
} from "./client-drafts"
import { FIELD_CLASS, Field, FormError, IdentityFields } from "./client-fields"
import { useClients } from "./clients-context"

interface SectionProps {
  readonly client: Client
  readonly edits: ClientEdits
  readonly onChange: (change: ClientEdits) => void
}

function GeneralSection({ client, edits, onChange }: SectionProps): JSX.Element {
  const { name, initials, color, folder } = { ...fieldsOf(client), ...edits }
  return (
    <>
      <IdentityFields name={name} initials={initials} color={color} onChange={onChange} />
      <Field id="client-folder" label="Carpeta (opcional)">
        <Input
          id="client-folder"
          value={folder}
          onChange={(event) => onChange({ folder: event.target.value })}
          placeholder="Ruta completa de una carpeta que ya exista"
          spellCheck={false}
          className={`${FIELD_CLASS} font-mono`}
        />
      </Field>
    </>
  )
}

function BrandSection({ client, edits, onChange }: SectionProps): JSX.Element {
  return (
    <>
      <div className="flex items-center gap-3">
        <p className="m-0 flex-1 text-xs text-(--ink-200)">
          Colores, letras, logos y forma de hablar que Aivora usa en sus piezas.
        </p>
        <BrandButton client={client} />
      </div>
      <Field id="client-notes" label="Notas de marca">
        <Textarea
          id="client-notes"
          value={edits.brandNotes ?? client.brandNotes}
          maxLength={CLIENT_LIMITS.brandNotesLength}
          onChange={(event) => onChange({ brandNotes: event.target.value })}
          placeholder="Tono, público, qué evitar…"
          className={`${FIELD_CLASS} min-h-28`}
        />
      </Field>
    </>
  )
}

function AccountsSection({ client, edits, onChange }: SectionProps): JSX.Element {
  const { facebookAccount, instagramAccount } = { ...fieldsOf(client), ...edits }
  const unlinked = edits.unlinkMetaPage === true
  const linked = client.metaPageName !== undefined && !unlinked
  return (
    <>
      <div className="flex gap-3 phone:flex-col">
        <Field
          id="client-facebook"
          label={linked ? "Página de Meta vinculada" : "Página de Facebook (opcional)"}
          className="flex-1"
        >
          <Input
            id="client-facebook"
            value={facebookAccount}
            readOnly={linked}
            maxLength={CLIENT_LIMITS.accountLength}
            onChange={(event) => onChange({ facebookAccount: event.target.value })}
            placeholder="Nombre de la página"
            aria-describedby="client-accounts-note"
            className={FIELD_CLASS}
          />
          {linked ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => onChange({ unlinkMetaPage: true })}
            >
              Cambiar o quitar
            </Button>
          ) : null}
        </Field>
        <Field id="client-instagram" label="Cuenta de Instagram (opcional)" className="flex-1">
          <Input
            id="client-instagram"
            value={instagramAccount}
            maxLength={CLIENT_LIMITS.accountLength}
            onChange={(event) => onChange({ instagramAccount: event.target.value })}
            placeholder="@usuario"
            spellCheck={false}
            aria-describedby="client-accounts-note"
            className={FIELD_CLASS}
          />
        </Field>
      </div>
      <p id="client-accounts-note" className="m-0 text-[#A1A1AA] text-xs">
        {unlinked
          ? "Al guardar se quita la página vinculada. La próxima vez que publiques, Aivora te pedirá elegir otra en Meta."
          : "Escríbelas tal como las muestra Meta. Aivora solo publica si la cuenta abierta coincide."}
      </p>
    </>
  )
}

const FORM_SECTIONS: Partial<Record<ClientSectionId, (props: SectionProps) => JSX.Element>> = {
  general: GeneralSection,
  brand: BrandSection,
  accounts: AccountsSection,
}

export interface ClientSettingsProps {
  readonly client: Client
  readonly section: ClientSectionId
  readonly onSection: (section: ClientSectionId) => void
}

export function ClientSettings({ client, section, onSection }: ClientSettingsProps): JSX.Element {
  const { save, setEditing } = useClients()
  const work = useClientWork(client.id)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const [discards, setDiscards] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const formId = useId()
  const unfinished = unfinishedSections(work)
  const FormSection = FORM_SECTIONS[section]

  useEffect(() => {
    heading.current?.focus()
    setEditing(true)
    return () => setEditing(false)
  }, [setEditing])

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (saving || !hasEdits(work)) return
    setSaving(true)
    const failure = await submitClient(draftOf(client, work.edits), save)
    setSaving(false)
    setError(failure)
    if (failure === undefined) settleClient(client.id, work.edits)
  }

  return (
    <>
      <div className="flex items-center gap-3">
        <ClientAvatar client={client} className="size-8" />
        <h2
          ref={heading}
          tabIndex={-1}
          className="m-0 min-w-0 truncate text-lg font-semibold outline-none"
        >
          {client.name}
        </h2>
      </div>
      <Tabs
        value={section}
        onValueChange={(next) => onSection(next as ClientSectionId)}
        className="gap-6"
      >
        <TabsList
          aria-label="Configuración del cliente"
          className="flex-wrap justify-start group-data-[orientation=horizontal]/tabs:h-auto"
        >
          {CLIENT_SECTIONS.map(({ id, label }) => (
            <TabsTrigger key={id} value={id} className="h-7 flex-none px-3 phone:px-2">
              {label}
              {unfinished.has(id) ? (
                <>
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-brand" />
                  <span className="sr-only">(a medio editar)</span>
                </>
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={section}>
          <form
            id={formId}
            key={discards}
            onSubmit={(event) => void submit(event)}
            className="flex flex-col gap-4"
          >
            {FormSection === undefined ? null : (
              <FormSection
                client={client}
                edits={work.edits}
                onChange={(change) => editClient(client, change)}
              />
            )}
          </form>
          {section === "memory" ? (
            <ClientMemory
              clientId={client.id}
              title="Lo que Aivora recuerda"
              desc="Se usa en los chats de este cliente y en ningún otro."
            />
          ) : null}
          {section !== "browser" ? null : isRemote() ? (
            <OnlyOnComputer title="Navegador" />
          ) : (
            <ClientBrowser clientId={client.id} />
          )}
        </TabsContent>
      </Tabs>
      {hasEdits(work) ? (
        <div className="sticky bottom-4 flex flex-col gap-3 rounded-xl border border-white/10 bg-[#17171A] px-4 py-3">
          {error === undefined ? null : <FormError>{error}</FormError>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span role="status" className="flex-1 whitespace-nowrap text-sm">
              Cambios sin guardar
            </span>
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              className="h-8 rounded-lg px-3 text-[#D4D4D8]"
              onClick={() => {
                discardClient(client.id)
                setDiscards((count) => count + 1)
                setError(undefined)
              }}
            >
              Descartar
            </Button>
            <Button type="submit" form={formId} disabled={saving} className="h-8 rounded-lg px-3">
              Guardar
            </Button>
          </div>
        </div>
      ) : null}
    </>
  )
}
