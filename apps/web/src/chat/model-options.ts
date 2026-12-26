import type {
  ModelOptionDescriptor,
  ModelOptionValue,
  ProviderModel,
  SelectModelOptionDescriptor,
} from "@aivora/contracts"

const OPTION_LABELS: Readonly<Record<string, string>> = {
  effort: "Esfuerzo",
  reasoningEffort: "Esfuerzo",
  fastMode: "Modo rápido",
  serviceTier: "Nivel de servicio",
  ultracode: "Ultracode",
  contextWindow: "Ventana de contexto",
  agent: "Agente",
}

const CHOICE_LABELS: Readonly<Record<string, string>> = {
  low: "Bajo",
  medium: "Medio",
  high: "Alto",
  xhigh: "Muy alto",
  max: "Máximo",
  ultracode: "Ultracode",
  ultrathink: "Ultrathink",
  default: "Predeterminado",
}

const EFFORT_IDS: ReadonlySet<string> = new Set(["effort", "reasoningEffort"])

const EFFORT_LEVELS: Readonly<Record<string, number>> = {
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
  max: 5,
  ultracode: 5,
  ultrathink: 5,
}

export function optionLabel(id: string): string {
  const known = OPTION_LABELS[id]
  if (known !== undefined) return known
  const words = id
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase())
  const text = words.join(" ")
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function choiceLabel(id: string, fallback: string): string {
  return CHOICE_LABELS[id] ?? fallback
}

export interface SelectChoice {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly isDefault: boolean
  readonly unavailable: boolean
}

export type ModelControl =
  | {
      readonly type: "select"
      readonly id: string
      readonly label: string
      readonly choices: readonly SelectChoice[]
      readonly value: string
    }
  | {
      readonly type: "boolean"
      readonly id: string
      readonly label: string
      readonly value: boolean
    }

function selectDefault(descriptor: SelectModelOptionDescriptor): string {
  return (
    descriptor.currentValue ??
    descriptor.options.find((choice) => choice.isDefault === true)?.id ??
    descriptor.options[0]?.id ??
    ""
  )
}

function savedValue(
  values: readonly ModelOptionValue[],
  id: string,
): ModelOptionValue["value"] | undefined {
  return values.find((value) => value.id === id)?.value
}

function offers(descriptor: ModelOptionDescriptor, value: ModelOptionValue["value"]): boolean {
  if (descriptor.type === "boolean") return typeof value === "boolean"
  return typeof value === "string" && descriptor.options.some((choice) => choice.id === value)
}

function withoutUltracodeEffort(
  model: ProviderModel,
  values: readonly ModelOptionValue[],
): readonly ModelOptionValue[] {
  const effort = model.optionDescriptors.find((descriptor) => descriptor.id === "effort")
  if (
    savedValue(values, "effort") !== "ultracode" ||
    effort === undefined ||
    offers(effort, "ultracode")
  ) {
    return values
  }
  return [
    ...values.filter((value) => value.id !== "effort"),
    { id: "effort", value: "xhigh" },
    ...(savedValue(values, "ultracode") === undefined ? [{ id: "ultracode", value: true }] : []),
  ]
}

function control(
  descriptor: ModelOptionDescriptor,
  values: readonly ModelOptionValue[],
): ModelControl {
  const saved = savedValue(values, descriptor.id)
  const label = optionLabel(descriptor.id)
  if (descriptor.type === "boolean") {
    const value = typeof saved === "boolean" ? saved : (descriptor.currentValue ?? false)
    return { type: "boolean", id: descriptor.id, label, value }
  }
  const choices: SelectChoice[] = descriptor.options
    .filter((choice) => descriptor.promptInjectedValues?.includes(choice.id) !== true)
    .map((choice) => ({
      id: choice.id,
      label: choiceLabel(choice.id, choice.label),
      ...(choice.description === undefined ? {} : { description: choice.description }),
      isDefault: choice.isDefault === true,
      unavailable: false,
    }))
  if (saved !== undefined && !offers(descriptor, saved)) {
    const id = String(saved)
    choices.push({ id, label: choiceLabel(id, id), isDefault: false, unavailable: true })
    return { type: "select", id: descriptor.id, label, choices, value: id }
  }
  const value = typeof saved === "string" ? saved : selectDefault(descriptor)
  return { type: "select", id: descriptor.id, label, choices, value }
}

export function modelControls(
  model: ProviderModel,
  values: readonly ModelOptionValue[],
): readonly ModelControl[] {
  const current = withoutUltracodeEffort(model, values)
  return model.optionDescriptors.map((descriptor) => control(descriptor, current))
}

export function sendableOptions(
  model: ProviderModel,
  values: readonly ModelOptionValue[],
): readonly ModelOptionValue[] {
  const current = withoutUltracodeEffort(model, values)
  const sendable: ModelOptionValue[] = []
  for (const descriptor of model.optionDescriptors) {
    const saved = savedValue(current, descriptor.id)
    if (saved !== undefined && !offers(descriptor, saved)) continue
    sendable.push({ id: descriptor.id, value: control(descriptor, current).value })
  }
  return sendable
}

export function keptOptions(
  model: ProviderModel,
  values: readonly ModelOptionValue[],
): readonly ModelOptionValue[] {
  return withoutUltracodeEffort(model, values).filter((value) => {
    const descriptor = model.optionDescriptors.find((entry) => entry.id === value.id)
    return descriptor !== undefined && offers(descriptor, value.value)
  })
}

function effortControl(
  model: ProviderModel,
  values: readonly ModelOptionValue[],
): Extract<ModelControl, { type: "select" }> | undefined {
  const found = modelControls(model, values).find(
    (entry) => entry.type === "select" && EFFORT_IDS.has(entry.id),
  )
  return found?.type === "select" ? found : undefined
}

export function effortLevel(
  model: ProviderModel,
  values: readonly ModelOptionValue[],
): number | null {
  const effort = effortControl(model, values)
  if (effort === undefined) return null
  return EFFORT_LEVELS[effort.value] ?? 0
}

export function fastModeOn(model: ProviderModel, values: readonly ModelOptionValue[]): boolean {
  const fast = modelControls(model, values).find((entry) => entry.id === "fastMode")
  return fast?.type === "boolean" && fast.value
}

export function shortModelName(name: string): string {
  return name.replace(/^Claude\s+/, "")
}

export interface TriggerParts {
  readonly name: string
  readonly effort?: string
  readonly fast: boolean
  readonly ultracode: boolean
  readonly contextWindow?: string
}

function selectedLabel(control: Extract<ModelControl, { type: "select" }>): string {
  return (
    control.choices.find((entry) => entry.id === control.value)?.label ??
    choiceLabel(control.value, control.value)
  )
}

export function triggerParts(
  model: ProviderModel,
  values: readonly ModelOptionValue[],
): TriggerParts {
  const controls = modelControls(model, values)
  const effort = effortControl(model, values)
  const context = controls.find((entry) => entry.id === "contextWindow")
  const ultracode = controls.find((entry) => entry.id === "ultracode")
  return {
    name: shortModelName(model.name),
    ...(effort === undefined ? {} : { effort: selectedLabel(effort) }),
    fast: fastModeOn(model, values),
    ultracode: ultracode?.type === "boolean" && ultracode.value,
    ...(context?.type === "select" ? { contextWindow: selectedLabel(context) } : {}),
  }
}

const FOOTER_IDS: ReadonlySet<string> = new Set(["serviceTier", "fastMode", "ultracode"])

export interface ControlGroups {
  readonly effort?: Extract<ModelControl, { type: "select" }>
  readonly others: readonly ModelControl[]
  readonly speed?: ModelControl
  readonly ultracode?: Extract<ModelControl, { type: "boolean" }>
}

export function groupControls(controls: readonly ModelControl[]): ControlGroups {
  const effort = controls.find((entry) => entry.type === "select" && EFFORT_IDS.has(entry.id))
  const speed =
    controls.find((entry) => entry.id === "serviceTier" && entry.type === "select") ??
    controls.find((entry) => entry.id === "fastMode" && entry.type === "boolean")
  const ultracode = controls.find((entry) => entry.id === "ultracode")
  return {
    ...(effort?.type === "select" ? { effort } : {}),
    others: controls.filter((entry) => entry !== effort && !FOOTER_IDS.has(entry.id)),
    ...(speed === undefined ? {} : { speed }),
    ...(ultracode?.type === "boolean" ? { ultracode } : {}),
  }
}
