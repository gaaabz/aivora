import {
  isDefaultProviderInstanceId,
  type ProviderEnvironmentVariable,
  type ProviderInstanceConfig,
  type ProviderInstanceDriverConfig,
  type ProviderInstanceMutation,
  type ProviderSettings,
  type ProviderSettingsEntry,
  type ProviderSettingsProviderId,
  type ProviderSetup,
  type ProviderStatus,
  resolveProviderInstanceDisplayName,
  validAccentColor,
} from "@aivora/contracts"
import { Plus, RotateCcw, X } from "lucide-react"
import type { JSX } from "react"
import { useEffect, useMemo, useRef, useState } from "react"
import { badgeTextColor } from "@/chat/model-picker"
import { useProviders } from "@/chat/providers"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { ProviderLogo } from "@/layout/provider-logo"
import { cn } from "@/lib/utils"

import type { TextField } from "../provider-settings"
import { useProviderSetup } from "../provider-setup"
import {
  DEFAULT_PROVIDER_ID,
  filterModels,
  modelCountLabel,
  modelRows,
  PROVIDER_INFOS,
  type ProviderInfo,
  providerInfo,
  providerSummary,
  type StatusTone,
  statusTone,
  verifiedAgo,
} from "../provider-status-model"
import { AddInstanceDialog, ENV_HELP_TEXT, HOME_DIR_HELP_TEXT } from "./add-instance-dialog"
import { ProviderAccentColorPicker } from "./provider-accent-color-picker"
import { type OnProviderSetup, ProviderSetupCard, setupLabel } from "./provider-setup-card"

const SWITCH_CLASS =
  "cursor-pointer data-[state=unchecked]:bg-[#3F3F46] dark:data-[state=unchecked]:bg-[#3F3F46]"

const FIELD_CLASS = "h-8 rounded-lg border-white/10 bg-[#141416] px-3 text-[#EDEDEF]"

const TONE_CLASS: Record<StatusTone, string> = {
  ready: "bg-[#22C55E]",
  warning: "bg-[#F59E0B]",
  error: "bg-[#EF4444]",
  disabled: "bg-[#3F3F46]",
  neutral: "bg-[#71717A]",
}

export type InstanceSettingsOutcome =
  | { readonly ok: true; readonly settings: ProviderSettings }
  | { readonly ok: false; readonly refusal: { readonly code: string; readonly message: string } }

export interface InstanceSettingsBridge {
  get(): Promise<InstanceSettingsOutcome>
  mutate(mutation: ProviderInstanceMutation): Promise<InstanceSettingsOutcome>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function settingsOutcomeOf(answer: unknown): InstanceSettingsOutcome {
  if (isRecord(answer) && answer.ok === true && isRecord(answer.settings)) {
    return { ok: true, settings: answer.settings as unknown as ProviderSettings }
  }
  if (isRecord(answer) && answer.ok === false && isRecord(answer.refusal)) {
    const { code, message } = answer.refusal
    if (typeof code === "string" && typeof message === "string") {
      return { ok: false, refusal: { code, message } }
    }
  }
  return {
    ok: false,
    refusal: { code: "settings_failed", message: "la respuesta de los ajustes no se pudo leer" },
  }
}

export function readInstanceSettingsBridge(candidate: unknown): InstanceSettingsBridge | undefined {
  if (!isRecord(candidate)) return undefined
  const { getProviderSettings, setProviderSettings } = candidate
  if (typeof getProviderSettings !== "function" || typeof setProviderSettings !== "function") {
    return undefined
  }
  return {
    get: async () => settingsOutcomeOf(await getProviderSettings.call(candidate)),
    mutate: async (mutation) =>
      settingsOutcomeOf(await setProviderSettings.call(candidate, mutation)),
  }
}

function legacyToInstance(
  driver: ProviderSettingsProviderId,
  entry: ProviderSettingsEntry,
): ProviderInstanceConfig {
  const config: {
    binaryPath?: string
    homePath?: string
    launchArgs?: string
    customModels?: ProviderSettingsEntry["customModels"]
  } = {}
  if (entry.binaryPath !== undefined) config.binaryPath = entry.binaryPath
  if (entry.homePath !== undefined) config.homePath = entry.homePath
  if (entry.launchArgs !== undefined) config.launchArgs = entry.launchArgs
  if (entry.customModels !== undefined) config.customModels = entry.customModels
  return {
    driver,
    ...(entry.enabled === undefined ? {} : { enabled: entry.enabled }),
    ...(entry.environment === undefined ? {} : { environment: entry.environment }),
    ...(Object.keys(config).length === 0 ? {} : { config }),
  }
}

export function instanceConfigOf(
  settings: ProviderSettings | undefined,
  instanceId: string,
  driverId: ProviderSettingsProviderId,
): ProviderInstanceConfig {
  const explicit = settings?.instances?.[instanceId]
  if (explicit !== undefined) return explicit
  if (isDefaultProviderInstanceId(instanceId)) {
    const legacy = settings?.providers[instanceId]
    if (legacy !== undefined) return legacyToInstance(driverId, legacy)
  }
  return { driver: driverId }
}

function withConfig(
  current: ProviderInstanceConfig,
  patch: ProviderInstanceDriverConfig,
): ProviderInstanceConfig {
  const config: ProviderInstanceDriverConfig = { ...current.config }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete config[key as keyof ProviderInstanceDriverConfig]
    else Object.assign(config, { [key]: value })
  }
  const { config: _previous, ...rest } = current
  return Object.keys(config).length === 0 ? rest : { ...rest, config }
}

export function instanceWithText(
  current: ProviderInstanceConfig,
  field: TextField,
  value: string,
): ProviderInstanceConfig {
  const text = value.trim()
  return withConfig(current, { [field]: text === "" ? undefined : text })
}

export function instanceWithEnabled(
  current: ProviderInstanceConfig,
  enabled: boolean,
): ProviderInstanceConfig {
  return { ...current, enabled }
}

export function instanceWithEnvironment(
  current: ProviderInstanceConfig,
  environment: readonly ProviderEnvironmentVariable[],
): ProviderInstanceConfig {
  if (environment.length === 0) {
    const { environment: _removed, ...rest } = current
    return rest
  }
  return { ...current, environment }
}

export function instanceWithCustomModels(
  current: ProviderInstanceConfig,
  customModels: ProviderInstanceDriverConfig["customModels"],
): ProviderInstanceConfig {
  return withConfig(current, {
    customModels:
      customModels !== undefined && customModels.length === 0 ? undefined : customModels,
  })
}

export function nameCommitNeeded(typed: string, confirmed: string): boolean {
  return typed.trim() !== confirmed
}

export function instanceWithDisplayName(
  current: ProviderInstanceConfig,
  name: string,
): ProviderInstanceConfig {
  const trimmed = name.trim()
  if (trimmed === "") {
    const { displayName: _removed, ...rest } = current
    return rest
  }
  return { ...current, displayName: trimmed }
}

export function instanceWithAccentColor(
  current: ProviderInstanceConfig,
  color: string | undefined,
): ProviderInstanceConfig {
  const valid = validAccentColor(color)
  if (valid === undefined) {
    const { accentColor: _removed, ...rest } = current
    return rest
  }
  return { ...current, accentColor: valid }
}

export interface ProviderInstanceView {
  readonly instanceId: string
  readonly driverId: ProviderSettingsProviderId
  readonly displayName: string
  readonly isDefault: boolean
  readonly enabled: boolean
  readonly accentColor?: string
  readonly status?: ProviderStatus
}

export function instanceViews(
  providers: readonly ProviderStatus[],
  settings: ProviderSettings | undefined,
): readonly ProviderInstanceView[] {
  const views: ProviderInstanceView[] = []
  for (const info of PROVIDER_INFOS) {
    const driverId = info.id
    const statuses = providers.filter((status) => status.id === driverId)
    const ordered = [
      ...statuses.filter((status) => status.instanceId === driverId),
      ...statuses.filter((status) => status.instanceId !== driverId),
    ]
    const seen = new Set<string>()
    for (const status of ordered) {
      seen.add(status.instanceId)
      const config = instanceConfigOf(settings, status.instanceId, driverId)
      const accent = validAccentColor(status.accentColor) ?? validAccentColor(config.accentColor)
      views.push({
        instanceId: status.instanceId,
        driverId,
        displayName: status.displayName,
        isDefault: status.instanceId === driverId,
        enabled: status.enabled,
        ...(accent === undefined ? {} : { accentColor: accent }),
        status,
      })
    }
    for (const [instanceId, config] of Object.entries(settings?.instances ?? {})) {
      if (config.driver !== driverId || seen.has(instanceId)) continue
      seen.add(instanceId)
      const accent = validAccentColor(config.accentColor)
      views.push({
        instanceId,
        driverId,
        displayName: resolveProviderInstanceDisplayName({
          driver: driverId,
          driverDisplayName: info.name,
          instanceId,
          displayName: config.displayName,
        }),
        isDefault: instanceId === driverId,
        enabled: config.enabled ?? true,
        ...(accent === undefined ? {} : { accentColor: accent }),
      })
    }
    if (!seen.has(driverId)) {
      const legacy = settings?.providers[driverId]
      views.push({
        instanceId: driverId,
        driverId,
        displayName: info.name,
        isDefault: true,
        enabled: legacy?.enabled ?? true,
      })
    }
  }
  return views
}

export interface ProviderVariable {
  readonly id: number
  readonly name: string
  readonly value: string
  readonly sensitive: boolean
  readonly configured: boolean
}

export function rowsFromEntry(
  environment: readonly ProviderEnvironmentVariable[] | undefined,
): readonly ProviderVariable[] {
  return (environment ?? []).map((variable, index) => ({
    id: index,
    name: variable.name,
    value: variable.sensitive ? "" : (variable.value ?? ""),
    sensitive: variable.sensitive,
    configured: variable.sensitive && variable.configured === true,
  }))
}

export function environmentFromRows(
  rows: readonly ProviderVariable[],
): readonly ProviderEnvironmentVariable[] {
  return rows
    .filter((row) => row.name.trim() !== "")
    .map((row) => {
      const name = row.name.trim()
      if (!row.sensitive) return { name, sensitive: false, value: row.value }
      return row.value === ""
        ? { name, sensitive: true }
        : { name, sensitive: true, value: row.value }
    })
}

export function deleteConfirmText(name: string): string {
  return `¿Eliminar la instancia ${name}?`
}

export function resetConfirmText(name: string): string {
  return `¿Restablecer ${name} a sus valores predeterminados?`
}

function StatusDot({ tone }: { readonly tone: StatusTone }): JSX.Element {
  return (
    <span
      data-tone={tone}
      aria-hidden="true"
      className={cn("size-2 flex-none rounded-full", TONE_CLASS[tone])}
    />
  )
}

export function VariableRow({
  variable,
  onChange,
  onCommit,
  onRemove,
}: {
  readonly variable: ProviderVariable
  readonly onChange: (variable: ProviderVariable) => void
  readonly onCommit: () => void
  readonly onRemove: () => void
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        value={variable.name}
        readOnly={variable.configured}
        onChange={(event) => onChange({ ...variable, name: event.target.value })}
        onBlur={onCommit}
        aria-label="Nombre de la variable"
        autoComplete="off"
        spellCheck={false}
        className={cn(FIELD_CLASS, "w-50 font-mono")}
      />
      <Input
        type={variable.sensitive ? "password" : "text"}
        value={variable.value}
        onChange={(event) => onChange({ ...variable, value: event.target.value })}
        onBlur={onCommit}
        placeholder={variable.configured ? "Configurada (valor oculto)" : ""}
        aria-label="Valor de la variable"
        autoComplete="off"
        spellCheck={false}
        className={cn(FIELD_CLASS, "min-w-40 flex-1 font-mono")}
      />
      <span className="flex flex-none items-center gap-2 text-xs text-[#A1A1AA]">
        <Switch
          checked={variable.sensitive}
          disabled={variable.configured}
          onCheckedChange={(checked) => onChange({ ...variable, sensitive: checked })}
          onBlur={onCommit}
          aria-label="Variable sensible"
          className={SWITCH_CLASS}
        />
        {variable.sensitive ? "Sensible" : "Texto plano"}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Quitar variable"
        onClick={onRemove}
        className="size-8 rounded-lg text-(--ink-250) hover:bg-[#17171A]"
      >
        <X strokeWidth={2} aria-hidden="true" className="size-4" />
      </Button>
    </div>
  )
}

function CustomModelForm({
  onAdd,
}: {
  readonly onAdd: (slug: string, name: string) => Promise<boolean>
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const [slug, setSlug] = useState("")
  const [name, setName] = useState("")

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex min-h-8 cursor-pointer items-center gap-2 text-[#D4D4D8] hover:text-white"
      >
        <Plus strokeWidth={2} aria-hidden="true" className="size-3" />
        Añadir modelo personalizado
      </button>
    )
  }

  const submit = async (): Promise<void> => {
    if (slug.trim() === "") return
    if (await onAdd(slug.trim(), name.trim())) {
      setSlug("")
      setName("")
      setOpen(false)
    }
  }

  return (
    <span className="flex flex-wrap items-center gap-2">
      <Input
        value={slug}
        onChange={(event) => setSlug(event.target.value)}
        placeholder="Identificador del modelo"
        aria-label="Identificador del modelo"
        spellCheck={false}
        className={cn(FIELD_CLASS, "w-44 font-mono")}
      />
      <Input
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder="Nombre"
        aria-label="Nombre del modelo"
        className={cn(FIELD_CLASS, "w-36")}
      />
      <Button
        type="button"
        variant="outline"
        onClick={() => void submit()}
        className="h-8 rounded-lg border-white/12 bg-transparent px-3 text-[#EDEDEF] hover:bg-[#17171A] hover:text-[#EDEDEF]"
      >
        Añadir
      </Button>
    </span>
  )
}

export type RemovalAction = "delete" | "reset"

export interface PendingRemoval {
  readonly instanceId: string
  readonly action: RemovalAction
}

export interface ProvidersViewProps {
  readonly settings: ProviderSettings | undefined
  readonly error: string | undefined
  readonly loading: boolean
  readonly now: number
  readonly instances: readonly ProviderInstanceView[]
  readonly selectedInstanceId: string
  readonly nameValue: string
  readonly fields: Readonly<Record<TextField, string>>
  readonly rows: readonly ProviderVariable[]
  readonly query: string
  readonly pendingRemoval: PendingRemoval | null
  readonly onSelect: (instanceId: string) => void
  readonly onEnabledChange: (instanceId: string, enabled: boolean) => void
  readonly onNameChange: (value: string) => void
  readonly onNameCommit: (value: string) => void
  readonly onAccentColorChange: (instanceId: string, color: string | undefined) => void
  readonly onFieldChange: (field: TextField, value: string) => void
  readonly onFieldCommit: (field: TextField, value: string) => void
  readonly onRowsChange: (rows: readonly ProviderVariable[]) => void
  readonly onRowsCommit: (rows: readonly ProviderVariable[]) => void
  readonly onQueryChange: (query: string) => void
  readonly onAddModel: (slug: string, name: string) => Promise<boolean>
  readonly onRemoveModel: (slug: string) => void
  readonly onRefresh: (instanceId: string) => void
  readonly onRequestRemoval: (action: RemovalAction) => void
  readonly onCancelRemoval: () => void
  readonly onConfirmRemoval: () => void
  readonly onAddInstance: () => void
  readonly setups?: readonly ProviderSetup[]
  readonly onSetup?: OnProviderSetup
}

function renderTextField(
  info: ProviderInfo,
  field: TextField,
  props: Pick<ProvidersViewProps, "fields" | "onFieldChange" | "onFieldCommit">,
): JSX.Element {
  const copy: Record<TextField, { label: string; hint: string; placeholder: string }> = {
    binaryPath: {
      label: "Ruta del binario",
      hint: `Ruta del ejecutable de ${info.bin}. Vacío usa el de este equipo.`,
      placeholder: info.bin,
    },
    homePath: {
      label: "Directorio de configuración",
      hint: HOME_DIR_HELP_TEXT,
      placeholder: "",
    },
    launchArgs: {
      label: "Argumentos de lanzamiento",
      hint: `Argumentos de CLI adicionales que se pasan a ${info.bin} al iniciar la sesión.`,
      placeholder: "",
    },
  }
  const { label, hint, placeholder } = copy[field]
  return (
    <div key={field} className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
      <div className="flex min-w-52 flex-1 flex-col gap-1">
        <span className="font-semibold">{label}</span>
        <span className="text-xs text-[#A1A1AA]">{hint}</span>
      </div>
      <Input
        value={props.fields[field]}
        onChange={(event) => props.onFieldChange(field, event.target.value)}
        onBlur={(event) => props.onFieldCommit(field, event.currentTarget.value)}
        placeholder={placeholder}
        aria-label={label}
        spellCheck={false}
        className={cn(FIELD_CLASS, "w-60 flex-none font-mono")}
      />
    </div>
  )
}

function InstanceAvatar({ view }: { readonly view: ProviderInstanceView }): JSX.Element {
  if (view.accentColor !== undefined) {
    return (
      <span
        aria-hidden="true"
        data-slot-name="instance-avatar"
        className="flex size-6 flex-none items-center justify-center rounded-full text-xs font-bold"
        style={{ background: view.accentColor, color: badgeTextColor(view.accentColor) }}
      >
        {view.displayName.charAt(0).toUpperCase()}
      </span>
    )
  }
  return (
    <span className="flex size-6 flex-none items-center justify-center">
      <ProviderLogo provider={view.driverId} size={22} tile={false} />
    </span>
  )
}

export function ProvidersView(props: ProvidersViewProps): JSX.Element {
  const { instances, rows } = props
  const selected =
    instances.find((view) => view.instanceId === props.selectedInstanceId) ?? instances[0]
  const info: ProviderInfo =
    selected === undefined ? providerInfo("claude") : providerInfo(selected.driverId)
  const status = selected?.status
  const enabled = selected?.enabled ?? true
  const summary = providerSummary(status, enabled)
  const verified = verifiedAgo(status?.checkedAt, props.now)
  const customModels =
    selected === undefined
      ? []
      : (instanceConfigOf(props.settings, selected.instanceId, selected.driverId).config
          ?.customModels ?? [])
  const modelList = modelRows(status, customModels)
  const visibleModels = filterModels(modelList, props.query)
  const confirming =
    props.pendingRemoval !== null &&
    selected !== undefined &&
    props.pendingRemoval.instanceId === selected.instanceId
      ? props.pendingRemoval.action
      : null

  const { onSetup } = props
  const setupOf = (view: ProviderInstanceView): ProviderSetup | undefined =>
    props.setups?.find((setup) => setup.driver === view.driverId)
  const hasOwnPath = (view: ProviderInstanceView): boolean =>
    (instanceConfigOf(props.settings, view.instanceId, view.driverId).config?.binaryPath ?? "") !==
    ""
  const canInstall = (view: ProviderInstanceView): boolean => {
    const setup = setupOf(view)
    return setup?.state === "missing" && setup.task === undefined && !hasOwnPath(view)
  }
  const setup = selected === undefined ? undefined : setupOf(selected)

  return (
    <>
      <div className="flex items-center justify-between">
        <h2 className="m-0 text-lg font-semibold">Proveedores</h2>
        <Button
          type="button"
          variant="outline"
          onClick={props.onAddInstance}
          className="h-8 gap-2 rounded-lg border-white/12 bg-transparent px-3 font-medium text-[#EDEDEF] hover:bg-[#17171A] hover:text-[#EDEDEF]"
        >
          <Plus strokeWidth={2} aria-hidden="true" className="size-3" />
          Agregar instancia
        </Button>
      </div>
      <div className="flex overflow-hidden rounded-xl border border-white/7 bg-[#0E0E10]">
        <div className="flex w-72 flex-none flex-col border-r border-white/6">
          {PROVIDER_INFOS.map((driverInfo) => (
            <div key={driverInfo.id} className="flex flex-col">
              <span className="border-b border-white/6 px-4 pt-3 pb-2 text-xs font-semibold tracking-wide text-(--ink-250) uppercase">
                {driverInfo.name}
              </span>
              {instances
                .filter((view) => view.driverId === driverInfo.id)
                .map((view) => {
                  const on = view.enabled
                  const active = selected !== undefined && view.instanceId === selected.instanceId
                  return (
                    <div
                      key={view.instanceId}
                      data-instance-id={view.instanceId}
                      className={cn(
                        "flex items-center gap-3 border-b border-white/6 px-4 py-3",
                        active && "bg-[#17171A]",
                      )}
                    >
                      <button
                        type="button"
                        aria-current={active ? "true" : undefined}
                        onClick={() => props.onSelect(view.instanceId)}
                        className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 text-left outline-none"
                      >
                        <InstanceAvatar view={view} />
                        <span className="flex min-w-0 flex-1 flex-col gap-1">
                          <span
                            className={cn(
                              "flex items-baseline gap-2 font-semibold",
                              on ? "text-[#EDEDEF]" : "text-[#A1A1AA]",
                            )}
                          >
                            {view.displayName}
                            {view.status?.version ? (
                              <span className="font-mono text-xs font-normal text-(--ink-250)">
                                {`v${view.status.version.replace(/^v/, "")}`}
                              </span>
                            ) : null}
                          </span>
                          <span className="flex items-center gap-2 text-xs text-(--ink-250)">
                            <StatusDot tone={statusTone(view.status, on)} />
                            {(on && !hasOwnPath(view)
                              ? setupLabel(setupOf(view), view.status?.auth)
                              : undefined) ?? providerSummary(view.status, on).title}
                          </span>
                        </span>
                      </button>
                      {on && canInstall(view) && onSetup !== undefined ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label={`Instalar ${view.displayName}`}
                          onClick={() => {
                            props.onSelect(view.instanceId)
                            onSetup({ action: "install", driver: view.driverId })
                          }}
                        >
                          Instalar
                        </Button>
                      ) : (
                        <Switch
                          checked={on}
                          onCheckedChange={(checked) =>
                            props.onEnabledChange(view.instanceId, checked)
                          }
                          aria-label={view.displayName}
                          className={SWITCH_CLASS}
                        />
                      )}
                    </div>
                  )
                })}
            </div>
          ))}
        </div>
        <div
          className="flex min-w-0 flex-1 flex-col gap-7 px-6 py-6"
          data-slot-name="instance-card"
          data-instance-id={selected?.instanceId}
        >
          {props.error === undefined ? null : (
            <div
              role="alert"
              className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-sm text-[#FCA5A5]"
            >
              {props.error}
            </div>
          )}
          {selected === undefined ||
          !enabled ||
          setup === undefined ||
          onSetup === undefined ? null : (
            <ProviderSetupCard
              setup={setup}
              instanceId={selected.instanceId}
              auth={status?.auth}
              installed={status?.installed}
              ownPath={hasOwnPath(selected)}
              onChange={onSetup}
            />
          )}
          <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
            <div className="flex min-w-52 flex-1 flex-col gap-1">
              <span className="font-semibold">Nombre</span>
              <span className="text-xs text-[#A1A1AA]">
                Confirma al salir del campo; vacío vuelve al nombre del driver.
              </span>
            </div>
            <Input
              value={props.nameValue}
              onChange={(event) => props.onNameChange(event.target.value)}
              onBlur={(event) => props.onNameCommit(event.currentTarget.value)}
              placeholder={selected?.displayName ?? info.name}
              aria-label="Nombre"
              spellCheck={false}
              className={cn(FIELD_CLASS, "w-60 flex-none")}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
            <div className="flex min-w-52 flex-1 flex-col gap-1">
              <span className="font-semibold">Color</span>
              <span className="text-xs text-[#A1A1AA]">Color de acento de la instancia.</span>
            </div>
            {selected === undefined ? null : (
              <ProviderAccentColorPicker
                key={selected.instanceId}
                value={selected.accentColor}
                onChange={(color) => props.onAccentColorChange(selected.instanceId, color)}
              />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 text-xs text-(--ink-250)">
            <StatusDot tone={statusTone(status, enabled)} />
            <span>{summary.title}</span>
            {verified === undefined ? null : <span>{verified}</span>}
            <button
              type="button"
              onClick={() => selected !== undefined && props.onRefresh(selected.instanceId)}
              disabled={props.loading}
              className="ml-auto flex min-h-8 cursor-pointer items-center gap-2 text-[#D4D4D8] hover:text-white disabled:cursor-default disabled:opacity-60"
            >
              <RotateCcw strokeWidth={2} aria-hidden="true" className="size-3" />
              Actualizar estado
            </button>
          </div>
          {summary.detail === undefined ||
          (selected !== undefined && setup?.state === "missing" && !hasOwnPath(selected)) ? null : (
            <span className="text-xs text-[#A1A1AA]">{summary.detail}</span>
          )}
          {renderTextField(info, "binaryPath", props)}
          {renderTextField(info, "homePath", props)}
          {renderTextField(info, "launchArgs", props)}
          <div className="flex flex-col gap-4">
            <h3 className="m-0 text-base font-semibold">Entorno</h3>
            <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
              <div className="flex min-w-52 flex-1 flex-col gap-1">
                <span className="font-semibold">Variables de entorno</span>
                <span className="text-xs text-[#A1A1AA]">{ENV_HELP_TEXT}</span>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  props.onRowsChange([
                    ...rows,
                    {
                      id: rows.reduce((max, row) => Math.max(max, row.id), -1) + 1,
                      name: "",
                      value: "",
                      sensitive: false,
                      configured: false,
                    },
                  ])
                }
                className="h-8 flex-none gap-2 rounded-lg border-white/12 bg-transparent px-3 font-medium text-[#EDEDEF] hover:bg-[#17171A] hover:text-[#EDEDEF]"
              >
                <Plus strokeWidth={2} aria-hidden="true" className="size-3" />
                Añadir variable
              </Button>
            </div>
            {rows.map((variable) => (
              <VariableRow
                key={variable.id}
                variable={variable}
                onChange={(next) =>
                  props.onRowsChange(rows.map((item) => (item.id === next.id ? next : item)))
                }
                onCommit={() => props.onRowsCommit(rows)}
                onRemove={() => props.onRowsCommit(rows.filter((item) => item.id !== variable.id))}
              />
            ))}
          </div>
          <div className="flex flex-col gap-4">
            <h3 className="m-0 text-base font-semibold">Modelos</h3>
            <span className="text-xs text-[#A1A1AA]">
              Los modelos personalizados se guardan en los ajustes de la instancia seleccionada.
            </span>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[#A1A1AA]">
              <Input
                value={props.query}
                onChange={(event) => props.onQueryChange(event.target.value)}
                placeholder="Filtrar modelos"
                aria-label="Filtrar modelos"
                className={cn(FIELD_CLASS, "w-50 placeholder:text-(--ink-250)")}
              />
              <span>{modelCountLabel(modelList.length)}</span>
              <div className="flex-1" />
              <CustomModelForm onAdd={props.onAddModel} />
            </div>
            <section
              key={`${selected?.instanceId}:${props.query}`}
              aria-label="Lista de modelos"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard scrolls this list
              tabIndex={0}
              className="-mx-2 max-h-64 overflow-y-auto rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              {visibleModels.map((model) => {
                return (
                  <div
                    key={model.slug}
                    className="flex h-10 items-center gap-3 border-t border-white/5 px-2"
                  >
                    <span className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden whitespace-nowrap">
                      <span className={"font-semibold text-[#EDEDEF]"}>{model.name}</span>
                      <span className="truncate font-mono text-xs text-(--ink-250)">
                        {model.slug}
                      </span>
                    </span>
                    {model.custom ? (
                      <>
                        <span className="flex-none text-xs text-(--ink-250)">personalizado</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`Quitar ${model.name}`}
                          onClick={() => props.onRemoveModel(model.slug)}
                          className="size-8 rounded-lg text-(--ink-250) hover:bg-[#17171A]"
                        >
                          <X strokeWidth={2} aria-hidden="true" className="size-4" />
                        </Button>
                      </>
                    ) : null}
                  </div>
                )
              })}
              {visibleModels.length === 0 ? (
                <div className="border-t border-white/5 py-5 text-center text-(--ink-250)">
                  Sin modelos
                </div>
              ) : null}
            </section>
          </div>
          {selected === undefined || confirming !== null ? null : (
            <div className="flex items-center justify-end">
              {selected.isDefault ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => props.onRequestRemoval("reset")}
                  className="h-8 rounded-lg px-3 text-[#D4D4D8] hover:bg-[#17171A] hover:text-white"
                >
                  Restablecer
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => props.onRequestRemoval("delete")}
                  className="h-8 rounded-lg px-3 text-[#FCA5A5] hover:bg-[#17171A] hover:text-[#FCA5A5]"
                >
                  Eliminar instancia
                </Button>
              )}
            </div>
          )}
          {confirming === null || selected === undefined ? null : (
            <div
              role="alertdialog"
              aria-label={
                confirming === "delete" ? "Confirmar eliminación" : "Confirmar restablecimiento"
              }
              className="flex items-center justify-between gap-4 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-3"
            >
              <span className="text-sm text-[#FCA5A5]">
                {confirming === "delete"
                  ? deleteConfirmText(selected.displayName)
                  : resetConfirmText(selected.displayName)}
              </span>
              <span className="flex flex-none items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={props.onCancelRemoval}
                  className="h-8 rounded-lg px-3 text-[#D4D4D8] hover:bg-[#17171A] hover:text-white"
                >
                  Cancelar
                </Button>
                <Button
                  type="button"
                  onClick={props.onConfirmRemoval}
                  className="h-8 rounded-lg bg-[#DC2626] px-3 font-medium text-white hover:bg-[#DC2626]/90"
                >
                  {confirming === "delete" ? "Eliminar" : "Restablecer"}
                </Button>
              </span>
            </div>
          )}
        </div>
      </div>
    </>
  )
}

const CLOCK_TICK_MS = 30_000

function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS)
    return () => clearInterval(timer)
  }, [])
  return now
}

const NO_BRIDGE_MESSAGE = "esta ventana no puede acceder a los ajustes de los proveedores"

export function ProvidersPane(): JSX.Element {
  const providers = useProviders()
  const providerSetup = useProviderSetup(() => void providers.refresh())
  const now = useNow()
  const bridge = useMemo(
    () => readInstanceSettingsBridge((globalThis as { aivora?: unknown }).aivora),
    [],
  )
  const [settings, setSettings] = useState<ProviderSettings | undefined>(undefined)
  const [settingsError, setSettingsError] = useState<string | undefined>(undefined)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const [selectedInstanceId, setSelectedInstanceId] = useState<string>(DEFAULT_PROVIDER_ID)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({})
  const [rowsByInstance, setRowsByInstance] = useState<
    Partial<Record<string, readonly ProviderVariable[]>>
  >({})
  const [query, setQuery] = useState("")
  const [dialogOpen, setDialogOpen] = useState(false)
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null)

  useEffect(() => {
    if (bridge === undefined) {
      setSettingsError(NO_BRIDGE_MESSAGE)
      return
    }
    let live = true
    void bridge
      .get()
      .then((outcome) => {
        if (!live) return
        if (outcome.ok) setSettings(outcome.settings)
        else setSettingsError(outcome.refusal.message)
      })
      .catch(() => {
        if (live) setSettingsError(NO_BRIDGE_MESSAGE)
      })
    return () => {
      live = false
    }
  }, [bridge])

  const instances = instanceViews(providers.providers, settings)
  const selected =
    instances.find((view) => view.instanceId === selectedInstanceId) ??
    instances.find((view) => view.instanceId === DEFAULT_PROVIDER_ID) ??
    instances[0]
  const selectedId = selected?.instanceId ?? DEFAULT_PROVIDER_ID
  const selectedDriver = selected?.driverId ?? "codex"
  const entry = instanceConfigOf(settings, selectedId, selectedDriver)
  const draftKey = (field: TextField): string => `${selectedId}:${field}`
  const fields: Record<TextField, string> = {
    binaryPath: drafts[draftKey("binaryPath")] ?? entry.config?.binaryPath ?? "",
    homePath: drafts[draftKey("homePath")] ?? entry.config?.homePath ?? "",
    launchArgs: drafts[draftKey("launchArgs")] ?? entry.config?.launchArgs ?? "",
  }
  const rows = rowsByInstance[selectedId] ?? rowsFromEntry(entry.environment)
  const nameValue = nameDrafts[selectedId] ?? selected?.displayName ?? ""

  const mutate = (mutation: ProviderInstanceMutation): Promise<string | undefined> => {
    const run = async (): Promise<string | undefined> => {
      if (bridge === undefined) {
        setSettingsError(NO_BRIDGE_MESSAGE)
        return NO_BRIDGE_MESSAGE
      }
      try {
        const outcome = await bridge.mutate(mutation)
        if (outcome.ok) {
          setSettings(outcome.settings)
          setSettingsError(undefined)
          void providers.refresh()
          return undefined
        }
        setSettingsError(outcome.refusal.message)
        return outcome.refusal.message
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        setSettingsError(message)
        return message
      }
    }
    const result = queue.current.then(run, run)
    queue.current = result.catch(() => undefined)
    return result
  }

  const upsert = (
    instanceId: string,
    _driverId: ProviderSettingsProviderId,
    next: ProviderInstanceConfig,
  ): Promise<string | undefined> => mutate({ operation: "upsert", instanceId, instance: next })

  const commitField = (field: TextField, value: string): void => {
    const id = selectedId
    const driverId = selectedDriver
    const key = draftKey(field)
    const current = instanceConfigOf(settings, id, driverId)
    void upsert(id, driverId, instanceWithText(current, field, value)).then((failure) => {
      if (failure !== undefined) return
      setDrafts((draftsNow) => {
        const { [key]: _saved, ...rest } = draftsNow
        return rest
      })
    })
  }

  const commitRows = (next: readonly ProviderVariable[]): void => {
    const id = selectedId
    const driverId = selectedDriver
    setRowsByInstance((current) => ({ ...current, [id]: next }))
    const current = instanceConfigOf(settings, id, driverId)
    void upsert(id, driverId, instanceWithEnvironment(current, environmentFromRows(next))).then(
      (failure) => {
        if (failure !== undefined) return
        const sent = new Map(next.map((row) => [row.id, row.value]))
        setRowsByInstance((rowsNow) => ({
          ...rowsNow,
          [id]: (rowsNow[id] ?? next).map((row) =>
            row.sensitive && row.name.trim() !== "" && sent.get(row.id) === row.value
              ? { ...row, value: "", configured: true }
              : row,
          ),
        }))
      },
    )
  }

  const customModels = entry.config?.customModels ?? []
  const takenIds = [
    ...new Set([
      ...Object.keys(settings?.instances ?? {}),
      ...providers.providers.map((status) => status.instanceId),
    ]),
  ]
  const authenticatedDrivers = [
    ...new Set(
      providers.providers
        .filter((status) => status.auth === "authenticated")
        .map((status) => status.id)
        .filter((id) => id === "claude" || id === "codex"),
    ),
  ] as ProviderSettingsProviderId[]

  return (
    <>
      <ProvidersView
        settings={settings}
        error={settingsError ?? providers.error ?? providerSetup.error}
        loading={providers.loading}
        now={now}
        instances={instances}
        selectedInstanceId={selectedId}
        nameValue={nameValue}
        fields={fields}
        rows={rows}
        query={query}
        pendingRemoval={pendingRemoval}
        onSelect={setSelectedInstanceId}
        onEnabledChange={(instanceId, enabled) => {
          const view = instances.find((candidate) => candidate.instanceId === instanceId)
          if (view === undefined) return
          const current = instanceConfigOf(settings, instanceId, view.driverId)
          void upsert(instanceId, view.driverId, instanceWithEnabled(current, enabled))
        }}
        onNameChange={(value) => setNameDrafts((current) => ({ ...current, [selectedId]: value }))}
        onNameCommit={(value) => {
          const id = selectedId
          if (!nameCommitNeeded(value, selected?.displayName ?? "")) {
            setNameDrafts((draftsNow) => {
              const { [id]: _saved, ...rest } = draftsNow
              return rest
            })
            return
          }
          const driverId = selectedDriver
          const current = instanceConfigOf(settings, id, driverId)
          void upsert(id, driverId, instanceWithDisplayName(current, value)).then((failure) => {
            if (failure !== undefined) return
            setNameDrafts((draftsNow) => {
              const { [id]: _saved, ...rest } = draftsNow
              return rest
            })
          })
        }}
        onAccentColorChange={(instanceId, color) => {
          const view = instances.find((candidate) => candidate.instanceId === instanceId)
          if (view === undefined) return
          const current = instanceConfigOf(settings, instanceId, view.driverId)
          void upsert(instanceId, view.driverId, instanceWithAccentColor(current, color))
        }}
        onFieldChange={(field, value) =>
          setDrafts((current) => ({ ...current, [draftKey(field)]: value }))
        }
        onFieldCommit={commitField}
        onRowsChange={(next) =>
          setRowsByInstance((current) => ({ ...current, [selectedId]: next }))
        }
        onRowsCommit={commitRows}
        onQueryChange={setQuery}
        onAddModel={(slug, name) => {
          const id = selectedId
          const driverId = selectedDriver
          const current = instanceConfigOf(settings, id, driverId)
          const next = [
            ...(current.config?.customModels?.filter((model) => model.slug !== slug) ?? []),
            { slug, name },
          ]
          return upsert(id, driverId, instanceWithCustomModels(current, next)).then(
            (failure) => failure === undefined,
          )
        }}
        onRemoveModel={(slug) => {
          const id = selectedId
          const driverId = selectedDriver
          const current = instanceConfigOf(settings, id, driverId)
          void upsert(
            id,
            driverId,
            instanceWithCustomModels(
              current,
              (current.config?.customModels ?? customModels).filter((model) => model.slug !== slug),
            ),
          )
        }}
        onRefresh={(instanceId) => void providers.refresh(instanceId)}
        onRequestRemoval={(action) => setPendingRemoval({ instanceId: selectedId, action })}
        onCancelRemoval={() => setPendingRemoval(null)}
        onConfirmRemoval={() => {
          if (pendingRemoval === null) return
          const target = pendingRemoval.instanceId
          const driverId =
            instances.find((view) => view.instanceId === target)?.driverId ?? selectedDriver
          setPendingRemoval(null)
          void mutate({ operation: "remove", instanceId: target }).then((failure) => {
            if (failure !== undefined) return
            if (target === selectedId) setSelectedInstanceId(driverId)
          })
        }}
        onAddInstance={() => setDialogOpen(true)}
        setups={providerSetup.setups}
        onSetup={providerSetup.change}
      />
      <AddInstanceDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        takenIds={takenIds}
        authenticatedDrivers={authenticatedDrivers}
        setups={providerSetup.setups}
        onSetup={providerSetup.change}
        onCreate={(mutation) => mutate(mutation)}
      />
    </>
  )
}
