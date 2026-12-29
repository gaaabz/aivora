import {
  deriveProviderInstanceId,
  type ProviderInstanceDriverConfig,
  type ProviderInstanceMutation,
  type ProviderSettingsProviderId,
  type ProviderSetup,
  providerInstanceIdError,
  validAccentColor,
} from "@aivora/contracts"
import { Plus } from "lucide-react"
import type { JSX } from "react"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

import { providerInfo } from "../provider-status-model"
import { ProviderAccentColorPicker } from "./provider-accent-color-picker"
import { type OnProviderSetup, ProviderSetupCard } from "./provider-setup-card"
import { environmentFromRows, type ProviderVariable, VariableRow } from "./providers-pane"

export const HOME_DIR_HELP_TEXT =
  "Usa un directorio distinto por cuenta (por ejemplo ~/.claude_personal) e inicia sesión desde aquí al guardarla. No uses HOME."

export const ENV_HELP_TEXT =
  "Las claves de API y los endpoints van aquí, no en los argumentos de lanzamiento."

const DRIVER_ORDER: readonly ProviderSettingsProviderId[] = ["claude", "codex"]

const SHORT_DRIVER_NAMES: Readonly<Record<ProviderSettingsProviderId, string>> = {
  claude: "Claude",
  codex: "Codex",
}

export function multipleAccountsText(driver: ProviderSettingsProviderId): string {
  return `No recomendamos gestionar varias cuentas de ${SHORT_DRIVER_NAMES[driver]} en Aivora. Aivora no incluye un cambiador automático de cuentas para no arriesgar bloqueos por los términos del proveedor; agregar una cuenta separada de trabajo o personal sí está soportado.`
}

export function previewInstanceId(
  driver: ProviderSettingsProviderId,
  name: string,
  takenIds: readonly string[],
): string {
  const effective = name.trim() === "" ? providerInfo(driver).name : name
  return deriveProviderInstanceId(driver, effective, takenIds)
}

export function instanceIdEditError(instanceId: string): string | undefined {
  return providerInstanceIdError(instanceId)
}

export function instanceIdSaveError(
  instanceId: string,
  takenIds: readonly string[],
): string | undefined {
  return providerInstanceIdError(instanceId, takenIds)
}

export function nameForDriverChange(args: {
  readonly name: string
  readonly edited: boolean
  readonly nextDriver: ProviderSettingsProviderId
}): string {
  return args.edited ? args.name : providerInfo(args.nextDriver).name
}

export interface CreateInstanceInput {
  readonly driver: ProviderSettingsProviderId
  readonly name: string
  readonly accentColor?: string
  readonly instanceId: string
  readonly binaryPath: string
  readonly homePath: string
  readonly launchArgs: string
  readonly rows: readonly ProviderVariable[]
}

export function buildCreateMutation(input: CreateInstanceInput): ProviderInstanceMutation {
  const config: {
    binaryPath?: string
    homePath?: string
    launchArgs?: string
  } = {}
  if (input.binaryPath.trim() !== "") config.binaryPath = input.binaryPath.trim()
  if (input.homePath.trim() !== "") config.homePath = input.homePath.trim()
  if (input.launchArgs.trim() !== "") config.launchArgs = input.launchArgs.trim()
  const driverConfig: ProviderInstanceDriverConfig = Object.keys(config).length === 0 ? {} : config
  const displayName = input.name.trim()
  const environment = environmentFromRows(input.rows)
  const color = validAccentColor(input.accentColor)
  return {
    operation: "create",
    instanceId: input.instanceId,
    instance: {
      driver: input.driver,
      ...(displayName === "" || displayName === providerInfo(input.driver).name
        ? {}
        : { displayName }),
      ...(color === undefined ? {} : { accentColor: color }),
      ...(environment.length === 0 ? {} : { environment }),
      ...(Object.keys(driverConfig).length === 0 ? {} : { config: driverConfig }),
    },
  }
}

export type AddInstanceSubmitOutcome =
  | { readonly closed: true }
  | { readonly closed: false; readonly error: string }

export async function submitAddInstance(
  values: CreateInstanceInput,
  takenIds: readonly string[],
  onCreate: (mutation: ProviderInstanceMutation) => Promise<string | undefined>,
): Promise<AddInstanceSubmitOutcome> {
  const invalid = instanceIdSaveError(values.instanceId, takenIds)
  if (invalid !== undefined) return { closed: false, error: invalid }
  try {
    const failure = await onCreate(buildCreateMutation(values))
    return failure === undefined ? { closed: true } : { closed: false, error: failure }
  } catch (error) {
    return {
      closed: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

const FIELD_CLASS = "h-8 rounded-lg border-white/10 bg-[#141416] px-3 text-[#EDEDEF]"

export interface AddInstanceFormProps {
  readonly takenIds: readonly string[]
  readonly authenticatedDrivers: readonly ProviderSettingsProviderId[]
  readonly onCreate: (mutation: ProviderInstanceMutation) => Promise<string | undefined>
  readonly setups?: readonly ProviderSetup[]
  readonly onSetup?: OnProviderSetup
  readonly onClose: () => void
}

export function AddInstanceForm({
  takenIds,
  authenticatedDrivers,
  onCreate,
  onClose,
  setups,
  onSetup,
}: AddInstanceFormProps): JSX.Element {
  const [driver, setDriver] = useState<ProviderSettingsProviderId>("claude")
  const [name, setName] = useState(providerInfo("claude").name)
  const [nameEdited, setNameEdited] = useState(false)
  const [color, setColor] = useState<string | undefined>(undefined)
  const [manualId, setManualId] = useState<string | null>(null)
  const [idTouched, setIdTouched] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [binaryPath, setBinaryPath] = useState("")
  const [homePath, setHomePath] = useState("")
  const [launchArgs, setLaunchArgs] = useState("")
  const [rows, setRows] = useState<readonly ProviderVariable[]>([])
  const [saveError, setSaveError] = useState<string | undefined>(undefined)
  const [saving, setSaving] = useState(false)

  const info = providerInfo(driver)
  const setup = setups?.find((candidate) => candidate.driver === driver)
  const preview = previewInstanceId(driver, name, takenIds)
  const instanceId = manualId ?? preview
  const editError = idTouched && manualId !== null ? instanceIdEditError(manualId) : undefined
  const showMultipleAccounts = authenticatedDrivers.includes(driver)

  const changeDriver = (next: ProviderSettingsProviderId): void => {
    setName(nameForDriverChange({ name, edited: nameEdited, nextDriver: next }))
    setDriver(next)
  }

  const save = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    setSaveError(undefined)
    const outcome = await submitAddInstance(
      {
        driver,
        name,
        accentColor: color,
        instanceId,
        binaryPath,
        homePath,
        launchArgs,
        rows,
      },
      takenIds,
      onCreate,
    )
    setSaving(false)
    if (outcome.closed) onClose()
    else setSaveError(outcome.error)
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-[#EDEDEF]">Proveedor</span>
        <span className="flex gap-2">
          {DRIVER_ORDER.map((candidate) => (
            <Button
              key={candidate}
              type="button"
              variant="outline"
              aria-pressed={candidate === driver}
              onClick={() => changeDriver(candidate)}
              className={cn(
                "h-8 rounded-lg border-white/12 bg-transparent px-3 text-[#EDEDEF] hover:bg-[#17171A] hover:text-[#EDEDEF]",
                candidate === driver &&
                  "border-brand bg-brand-tint dark:border-brand dark:bg-brand-tint",
              )}
            >
              {providerInfo(candidate).name}
            </Button>
          ))}
        </span>
      </div>
      {setup === undefined || setup.state === "installed" || onSetup === undefined ? null : (
        <ProviderSetupCard
          secondary
          setup={setup}
          ownPath={binaryPath.trim() !== ""}
          onChange={onSetup}
        />
      )}
      <div className="flex flex-col gap-2">
        <label htmlFor="add-instance-name" className="text-sm font-medium text-[#EDEDEF]">
          Nombre
        </label>
        <Input
          id="add-instance-name"
          value={name}
          onChange={(event) => {
            setName(event.target.value)
            setNameEdited(true)
          }}
          placeholder={info.name}
          spellCheck={false}
          className={cn(FIELD_CLASS, "text-sm")}
        />
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-[#EDEDEF]">Color</span>
        <ProviderAccentColorPicker value={color} onChange={setColor} />
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-[#EDEDEF]">ID</span>
        <span className="font-mono text-sm text-[#D4D4D8]">{instanceId}</span>
        <button
          type="button"
          onClick={() => setAdvanced((current) => !current)}
          aria-expanded={advanced}
          className="min-h-8 w-fit cursor-pointer text-sm text-[#A1A1AA] hover:text-white"
        >
          Avanzado
        </button>
        {advanced ? (
          <span className="flex flex-col gap-2">
            <Input
              value={instanceId}
              onChange={(event) => {
                setManualId(event.target.value)
                setSaveError(undefined)
              }}
              onBlur={() => setIdTouched(true)}
              aria-label="ID de la instancia"
              spellCheck={false}
              className={cn(FIELD_CLASS, "font-mono")}
            />
            {editError === undefined ? null : (
              <span role="alert" className="text-sm text-[#FCA5A5]">
                {editError}
              </span>
            )}
            {manualId === null ? null : (
              <button
                type="button"
                onClick={() => {
                  setManualId(null)
                  setIdTouched(false)
                }}
                className="min-h-8 w-fit cursor-pointer text-sm text-[#A1A1AA] hover:text-white"
              >
                Usar el ID derivado
              </button>
            )}
          </span>
        ) : null}
      </div>
      {showMultipleAccounts ? (
        <p
          role="note"
          data-slot-name="multiple-accounts-note"
          className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-[#D4D4D8]"
        >
          {multipleAccountsText(driver)}
        </p>
      ) : null}
      <div className="flex flex-col gap-2">
        <label htmlFor="add-instance-binary" className="text-sm font-medium text-[#EDEDEF]">
          Ruta del binario
        </label>
        <Input
          id="add-instance-binary"
          value={binaryPath}
          onChange={(event) => setBinaryPath(event.target.value)}
          placeholder={info.bin}
          spellCheck={false}
          className={cn(FIELD_CLASS, "font-mono")}
        />
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor="add-instance-home" className="text-sm font-medium text-[#EDEDEF]">
          Directorio de configuración
        </label>
        <span className="text-xs text-[#A1A1AA]">{HOME_DIR_HELP_TEXT}</span>
        <Input
          id="add-instance-home"
          value={homePath}
          onChange={(event) => setHomePath(event.target.value)}
          placeholder={info.homeVariable}
          spellCheck={false}
          className={cn(FIELD_CLASS, "font-mono")}
        />
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor="add-instance-args" className="text-sm font-medium text-[#EDEDEF]">
          Argumentos de lanzamiento
        </label>
        <Input
          id="add-instance-args"
          value={launchArgs}
          onChange={(event) => setLaunchArgs(event.target.value)}
          spellCheck={false}
          className={cn(FIELD_CLASS, "font-mono")}
        />
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-[#EDEDEF]">Variables de entorno</span>
        <span className="text-xs text-[#A1A1AA]">{ENV_HELP_TEXT}</span>
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            setRows((current) => [
              ...current,
              {
                id: current.reduce((max, row) => Math.max(max, row.id), -1) + 1,
                name: "",
                value: "",
                sensitive: false,
                configured: false,
              },
            ])
          }
          className="h-8 w-fit gap-2 rounded-lg border-white/12 bg-transparent px-3 font-medium text-[#EDEDEF] hover:bg-[#17171A] hover:text-[#EDEDEF]"
        >
          <Plus strokeWidth={2} aria-hidden="true" className="size-3" />
          Añadir variable
        </Button>
        {rows.map((variable) => (
          <VariableRow
            key={variable.id}
            variable={variable}
            onChange={(next) =>
              setRows((current) => current.map((item) => (item.id === next.id ? next : item)))
            }
            onCommit={() => undefined}
            onRemove={() => setRows((current) => current.filter((item) => item.id !== variable.id))}
          />
        ))}
      </div>
      {saveError === undefined ? null : (
        <div
          role="alert"
          data-slot-name="add-instance-error"
          className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-sm text-[#FCA5A5]"
        >
          {saveError}
        </div>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          onClick={onClose}
          className="h-8 rounded-lg px-3 text-[#D4D4D8] hover:bg-[#17171A] hover:text-white"
        >
          Cancelar
        </Button>
        <Button
          type="button"
          disabled={saving}
          onClick={() => void save()}
          className="h-8 rounded-lg px-3"
        >
          Guardar
        </Button>
      </div>
    </div>
  )
}

export interface AddInstanceDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly takenIds: readonly string[]
  readonly authenticatedDrivers: readonly ProviderSettingsProviderId[]
  readonly onCreate: (mutation: ProviderInstanceMutation) => Promise<string | undefined>
  readonly setups?: readonly ProviderSetup[]
  readonly onSetup?: OnProviderSetup
}

export function AddInstanceDialog({
  open,
  onOpenChange,
  takenIds,
  authenticatedDrivers,
  onCreate,
  setups,
  onSetup,
}: AddInstanceDialogProps): JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot-name="add-instance-dialog"
        className="max-h-[85vh] w-[min(560px,calc(100vw-2rem))] overflow-y-auto border-white/10 bg-[#101012] text-[#EDEDEF]"
      >
        <DialogHeader>
          <DialogTitle className="text-lg">Agregar instancia</DialogTitle>
        </DialogHeader>
        {open ? (
          <AddInstanceForm
            takenIds={takenIds}
            authenticatedDrivers={authenticatedDrivers}
            onCreate={onCreate}
            setups={setups}
            onSetup={onSetup}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
