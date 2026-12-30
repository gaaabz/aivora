import type {
  CommandExecutionItem,
  DynamicToolItem,
  ItemStatus,
  ProviderStatus,
  RetryInfo,
  RunStatus,
  TurnItem,
} from "@aivora/contracts"
import {
  CREATE_DESIGN_TOOL,
  CREATE_VIDEO_TOOL,
  EDIT_VIDEO_TOOL,
  GENERATE_IMAGE_TOOL,
  isTerminalRunStatus,
  TRANSCRIBE_VIDEO_TOOL,
} from "@aivora/contracts"

import { commandDisplayText } from "@/vendor/t3code/commandLabel"

import { resolveHandoffEndpoints, runSelectionOf } from "./handoff-model"
import type {
  ProviderRow,
  ProviderThinkingRow,
  ProviderTurnHeaderRow,
  ProviderWorkEntry,
  ProviderWorkGroupRow,
} from "./model/rows"
import {
  formatDuration,
  type ProviderRunState,
  type ProviderState,
  runDurationMs,
} from "./provider-state"
import { asksPerson, foldedRowIds, isSteer } from "./timeline/turn-fold"

const READ_TOOLS = new Set(["read", "read_file", "readfile", "view", "view_file"])

function drawsNothing(item: TurnItem): boolean {
  if (item.type === "reasoning" || item.type === "assistant_message") return item.text.trim() === ""
  if (item.type !== "user_input_request") return false
  const { browser, install } = item.questions[0] ?? {}
  return (
    item.answers === undefined &&
    !isActive(item.status) &&
    (browser !== undefined || install !== undefined)
  )
}

const ACTIVE_STATUSES: ReadonlySet<ItemStatus> = new Set(["idle", "pending", "running", "waiting"])

function isActive(status: ItemStatus): boolean {
  return ACTIVE_STATUSES.has(status)
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

export function commandStatusLabel(
  item: CommandExecutionItem,
  run: ProviderRunState | undefined,
): string {
  switch (item.status) {
    case "completed":
      return (item.exitCode !== undefined && item.exitCode !== 0) || item.outputIndicatesFailure
        ? "Comando fallido"
        : "Ejecutó comando"
    case "failed":
      return "Comando fallido"
    case "interrupted":
      return "Comando detenido"
    case "cancelled":
      return run?.status === "interrupted" ? "Comando detenido" : "Comando rechazado"
    default:
      return "Ejecutando comando"
  }
}

export function outputText(output: unknown): string {
  const text = Array.isArray(output) ? (output[0] as { text?: unknown } | undefined)?.text : output
  return typeof text === "string" ? text : ""
}

function failureMessage(output: unknown): string {
  try {
    const { error, message } = JSON.parse(outputText(output)) as {
      error?: unknown
      message?: unknown
    }
    return error !== undefined && typeof message === "string" ? message : ""
  } catch {
    return ""
  }
}

interface MediaStep {
  readonly name: string
  readonly detail: string
  readonly videoTarget?: string
}

export function imageStep(
  { status, output }: DynamicToolItem,
  active = "Generando imagen",
): MediaStep {
  if (isActive(status)) return { name: active, detail: "" }
  if (status === "cancelled" || status === "interrupted") {
    return { name: "Imagen cancelada", detail: "" }
  }
  const detail = failureMessage(output)
  return status === "failed" || detail !== ""
    ? { name: "No se creó la imagen", detail }
    : { name: "Imagen creada", detail: "" }
}

export function videoStep({ status, output, input }: DynamicToolItem): MediaStep {
  if (isActive(status)) {
    const pieceId = (input as { pieceId?: unknown } | null | undefined)?.pieceId
    return {
      name: "Creando vídeo",
      detail: "",
      ...(typeof pieceId === "string" ? { videoTarget: pieceId } : {}),
    }
  }
  if (status === "cancelled" || status === "interrupted") {
    return { name: "Vídeo cancelado", detail: "" }
  }
  const detail = failureMessage(output)
  return status === "failed" || detail !== ""
    ? { name: "No se creó el vídeo", detail }
    : { name: "Vídeo creado", detail: "" }
}

export function editStep({ status, output, input }: DynamicToolItem): MediaStep {
  if (isActive(status)) {
    const { clips } = (input ?? {}) as { clips?: unknown }
    const first = (Array.isArray(clips) ? clips[0] : undefined) as { videoId?: unknown } | undefined
    const videoId = first?.videoId
    return {
      name: "Editando vídeo",
      detail: "",
      ...(typeof videoId === "string" ? { videoTarget: videoId } : {}),
    }
  }
  if (status === "cancelled" || status === "interrupted") {
    return { name: "Edición cancelada", detail: "" }
  }
  const detail = failureMessage(output)
  return status === "failed" || detail !== ""
    ? { name: "No se editó el vídeo", detail }
    : { name: "Vídeo editado", detail: "" }
}

const TOOL_STEPS: Readonly<Record<string, readonly [string, string, string]>> = {
  prepare_piece: ["Preparando la pieza", "Preparó la pieza", "preparar la pieza"],
  list_imports: ["Mirando la biblioteca", "Miró la biblioteca", "mirar la biblioteca"],
  save_attachment: ["Guardando la foto", "Guardó la foto", "guardar la foto"],
  list_web_images: ["Buscando fotos en la web", "Buscó fotos en la web", "buscar fotos en la web"],
  save_web_image: [
    "Guardando una foto de internet",
    "Guardó una foto de internet",
    "guardar la foto",
  ],
  look_at_image: ["Mirando una imagen", "Miró una imagen", "mirar la imagen"],
  look_at_video: ["Mirando vídeo", "Miró el vídeo", "ver el vídeo"],
  transcribe_video: ["Escuchando el vídeo", "Escuchó el vídeo", "escuchar el vídeo"],
  correct_transcript: ["Corrigiendo el texto", "Corrigió el texto", "corregir el texto"],
  read_lotes: ["Leyendo las piezas", "Leyó las piezas", "leer las piezas"],
  save_lote: ["Guardando las piezas", "Guardó las piezas", "guardar las piezas"],
  edit_piece: ["Cambiando una pieza", "Cambió una pieza", "cambiar la pieza"],
  use_image: ["Poniendo la imagen", "Puso la imagen en la pieza", "poner la imagen"],
  use_video: ["Poniendo el vídeo", "Puso el vídeo en la pieza", "poner el vídeo"],
  read_brand: ["Leyendo la marca", "Leyó la marca", "leer la marca"],
  propose_brand: ["Proponiendo la marca", "Propuso cambios en la marca", "proponer la marca"],
  measure_colors: ["Midiendo los colores", "Midió los colores", "medir los colores"],
  list_designs: ["Buscando diseños", "Buscó diseños", "buscar diseños"],
  read_design: ["Leyendo un diseño", "Leyó un diseño", "leer el diseño"],
  read_design_skill: ["Leyendo la guía de diseño", "Leyó la guía de diseño", "leer la guía"],
  read_post_skill: [
    "Leyendo la guía de textos",
    "Leyó la guía de textos",
    "leer la guía de textos",
  ],
  discard_photo: ["Descartando la foto", "Descartó la foto", "descartar la foto"],
  read_photo_skill: ["Leyendo la guía de fotos", "Leyó la guía de fotos", "leer la guía de fotos"],
  read_video_skill: ["Leyendo la guía de vídeo", "Leyó la guía de vídeo", "leer la guía de vídeo"],
  create_task: ["Creando una tarea", "Creó una tarea", "crear la tarea"],
  list_tasks: ["Mirando las tareas", "Miró las tareas", "mirar las tareas"],
  update_task: ["Cambiando una tarea", "Cambió una tarea", "cambiar la tarea"],
  complete_task: ["Completando una tarea", "Completó una tarea", "completar la tarea"],
  browser_open: ["Abriendo el navegador", "Abrió una página", "abrir la página"],
  browser_look: ["Mirando la página", "Miró la página", "mirar la página"],
  browser_click: ["Pulsando en la página", "Pulsó en la página", "pulsar en la página"],
  browser_scroll: ["Recorriendo la página", "Recorrió la página", "recorrer la página"],
  browser_back: ["Volviendo atrás", "Volvió a la página anterior", "volver atrás"],
  browser_save_posts: [
    "Guardando publicaciones",
    "Guardó publicaciones en la marca",
    "guardar las publicaciones",
  ],
  mem_save: ["Guardando un recuerdo", "Guardó un recuerdo", "guardar el recuerdo"],
  mem_search: ["Buscando recuerdos", "Buscó recuerdos", "buscar recuerdos"],
  mem_get_observation: ["Leyendo un recuerdo", "Leyó un recuerdo", "leer el recuerdo"],
  mem_update: ["Cambiando un recuerdo", "Cambió un recuerdo", "cambiar el recuerdo"],
}

function namedStep({ name, status, output, input }: DynamicToolItem): MediaStep | undefined {
  const tool = Object.keys(TOOL_STEPS).find((known) => name.endsWith(known))
  const [active, done, action] = TOOL_STEPS[tool ?? ""] ?? []
  if (active === undefined || done === undefined) return undefined
  if (isActive(status)) {
    const { videoId } = (input ?? {}) as { videoId?: unknown }
    return {
      name: active,
      detail: "",
      ...(tool === TRANSCRIBE_VIDEO_TOOL && typeof videoId === "string"
        ? { videoTarget: videoId }
        : {}),
    }
  }
  const detail = failureMessage(output)
  return status === "completed" && detail === ""
    ? { name: done, detail: "" }
    : { name: `No se pudo ${action}`, detail }
}

function toolStep(item: DynamicToolItem): MediaStep | { readonly name: string } {
  if (item.name.endsWith(GENERATE_IMAGE_TOOL)) return imageStep(item)
  if (item.name.endsWith(CREATE_DESIGN_TOOL)) return imageStep(item, "Diseñando imagen")
  if (item.name.endsWith(EDIT_VIDEO_TOOL)) return editStep(item)
  return item.name.endsWith(CREATE_VIDEO_TOOL)
    ? videoStep(item)
    : (namedStep(item) ?? { name: item.name })
}

export function retryLabel(retry: RetryInfo | undefined): string | null {
  if (retry === undefined) return null
  if (retry.maxAttempts === undefined) return `Reintento ${retry.attempt}`
  return `Reintento ${retry.attempt} de ${retry.maxAttempts}`
}

export function summarizeWorkEntries(entries: readonly ProviderWorkEntry[]): string {
  let reads = 0
  let changes = 0
  let commands = 0
  let searched = false
  let tools = 0
  for (const entry of entries) {
    if (entry.kind === "thinking") continue
    if (entry.kind === "file-change") changes += 1
    else if (entry.kind === "command") commands += 1
    else if (entry.kind === "file-search") searched = true
    else if (entry.kind === "tool" && entry.read) reads += 1
    else tools += 1
  }
  const parts: string[] = []
  if (reads > 0) parts.push(`Leyó ${plural(reads, "archivo", "archivos")}`)
  if (changes > 0) parts.push(`Cambió ${plural(changes, "archivo", "archivos")}`)
  if (commands > 0) parts.push(`Ejecutó ${plural(commands, "comando", "comandos")}`)
  if (searched) parts.push("Buscó archivos")
  if (tools > 0) parts.push(`Usó ${plural(tools, "herramienta", "herramientas")}`)
  const phrases = parts.map((part, index) =>
    index === 0 ? part : part.charAt(0).toLowerCase() + part.slice(1),
  )
  if (phrases.length <= 1) return phrases[0] ?? ""
  return `${phrases.slice(0, -1).join(", ")} y ${phrases.at(-1)}`
}

export function turnHeaderLabel(run: ProviderRunState): string {
  const ms = runDurationMs(run)
  if (run.status === "interrupted") {
    return ms === null ? "Detuviste esta respuesta" : `Detuviste tras ${formatDuration(ms)}`
  }
  return ms === null ? "Trabajó" : `Trabajó durante ${formatDuration(ms)}`
}

function workEntry(item: TurnItem, state: ProviderState): ProviderWorkEntry | null {
  switch (item.type) {
    case "reasoning": {
      const active = item.streaming || isActive(item.status)
      return {
        kind: "thinking",
        id: item.id,
        label: active ? "Pensando" : "Pensó",
        active,
        text: item.text,
        preview: item.text.trim().split("\n").at(-1) ?? "",
        status: active ? "running" : item.status,
      }
    }
    case "command_execution":
      return {
        kind: "command",
        id: item.id,
        label: commandStatusLabel(item, state.runs[item.runId]),
        command: commandDisplayText(item.command),
        output: item.output ?? null,
        exitCode: item.exitCode ?? null,
        status: item.status,
      }
    case "file_change":
      return {
        kind: "file-change",
        id: item.id,
        path: item.path,
        additions: item.additions,
        deletions: item.deletions,
        diff: item.diff ?? null,
        status: item.status,
      }
    case "file_search":
      return {
        kind: "file-search",
        id: item.id,
        pattern: item.pattern,
        results: item.results,
        status: item.status,
      }
    case "web_search":
      return {
        kind: "web-search",
        id: item.id,
        patterns: item.patterns,
        results: item.results.map((result) => result.title ?? result.url),
        status: item.status,
      }
    case "dynamic_tool":
      return {
        kind: "tool",
        id: item.id,
        ...toolStep(item),
        read: READ_TOOLS.has(item.name.toLowerCase()),
        status: item.status,
      }
    default:
      return null
  }
}

function standaloneRow(
  item: TurnItem,
  providers: readonly ProviderStatus[],
  state: ProviderState,
): ProviderRow | null {
  switch (item.type) {
    case "user_message":
      return {
        kind: "provider-user",
        id: item.id,
        text: item.text,
        ...(item.attachments === undefined ? {} : { attachments: item.attachments }),
        ...(item.references === undefined ? {} : { references: item.references }),
        steered: isSteer(item),
        at: item.startedAt,
        status: item.status,
      }
    case "assistant_message":
      return {
        kind: "provider-assistant",
        id: item.id,
        text: item.text,
        streaming: item.streaming,
        at: item.startedAt === null ? null : item.updatedAt,
        status: item.status,
      }
    case "todo_list":
      return { kind: "provider-todo", id: item.id, steps: item.steps, status: item.status }
    case "proposed_plan":
      return {
        kind: "provider-plan",
        id: item.id,
        markdown: item.markdown,
        streaming: item.streaming,
        status: item.status,
      }
    case "system_notice":
      return {
        kind: "provider-notice",
        id: item.id,
        level: item.level,
        message: item.message,
        status: item.status,
      }
    case "error":
      return {
        kind: "provider-error",
        id: item.id,
        message: item.failure.message,
        retryLabel: retryLabel(item.retry),
        status: item.status,
      }
    case "compaction":
      return {
        kind: "provider-compaction",
        id: item.id,
        summary: item.summary,
        status: item.status,
      }
    case "run_interrupt_request":
      return {
        kind: "provider-interruption",
        id: item.id,
        message: item.message,
        status: item.status,
      }
    case "run_interrupt_result":
      return {
        kind: "provider-interruption",
        id: item.id,
        message: "Respuesta interrumpida",
        status: item.status,
      }
    case "approval_request":
      return {
        kind: "provider-request",
        id: item.id,
        request: "approval",
        requestId: item.requestId,
        item,
        status: item.status,
      }
    case "user_input_request":
      return {
        kind: "provider-request",
        id: item.id,
        request: "question",
        requestId: item.requestId,
        item,
        status: item.status,
      }
    case "handoff": {
      const resolved = resolveHandoffEndpoints(
        item,
        providers,
        runSelectionOf(state.items, item.runId),
      )
      return {
        kind: "provider-handoff",
        id: item.id,
        from: resolved.from,
        to: resolved.to,
        failed: item.status === "failed",
        status: item.status,
      }
    }
    default:
      return null
  }
}

function thinkingRow(entries: readonly ProviderWorkEntry[]): ProviderThinkingRow | null {
  const blocks = entries.filter((entry) => entry.kind === "thinking")
  const first = blocks[0]
  const last = blocks.at(-1)
  if (first === undefined || last === undefined || blocks.length < entries.length) return null
  const active = blocks.some((block) => block.active)
  const count = blocks.length
  return {
    kind: "provider-thinking",
    id: first.id,
    label: active ? "Pensando" : count > 1 ? `Pensó (×${count})` : "Pensó",
    active,
    count,
    text: blocks.map((block) => block.text).join("\n\n"),
    preview: last.preview,
    status: last.status,
  }
}

function currentStep(entry: ProviderWorkEntry): string {
  switch (entry.kind) {
    case "thinking":
      return entry.label
    case "command":
      return `${entry.label}: ${entry.command}`
    case "file-change":
      return `Cambiando ${entry.path}`
    case "file-search":
      return "Buscando archivos"
    case "web-search":
      return "Buscando en la web"
    case "tool":
      return entry.name
  }
}

function hasFailed(entry: ProviderWorkEntry): boolean {
  if (entry.kind === "thinking") return false
  if (entry.status === "failed") return true
  if (entry.kind === "command") return entry.label === "Comando fallido"
  return entry.kind === "tool" && entry.detail !== undefined && entry.detail !== ""
}

function groupRow(entries: readonly ProviderWorkEntry[]): ProviderWorkGroupRow {
  const current = entries.findLast((entry) => isActive(entry.status))
  return {
    kind: "provider-work-group",
    id: entries[0]?.id ?? "",
    summary: current === undefined ? summarizeWorkEntries(entries) : currentStep(current),
    active: current !== undefined,
    step: current?.kind ?? null,
    failures: entries.filter(hasFailed).length,
    entries,
  }
}

interface PlacedRow {
  readonly row: ProviderRow
  readonly runId: string
  readonly work?: readonly ProviderWorkEntry[]
}

const ACTIVE_RUN: ReadonlySet<RunStatus> = new Set(["preparing", "starting", "running", "waiting"])

export function activeRun(state: ProviderState): ProviderRunState | undefined {
  return state.runOrder
    .map((runId) => state.runs[runId])
    .findLast((run) => run !== undefined && ACTIVE_RUN.has(run.status))
}

function showsActivity(item: TurnItem): boolean {
  if (!isActive(item.status) && !("streaming" in item && item.streaming)) return false
  switch (item.type) {
    case "assistant_message":
    case "reasoning":
      return item.text.trim() !== ""
    case "user_message":
    case "todo_list":
    case "system_notice":
    case "error":
    case "handoff":
      return false
    default:
      return true
  }
}

function waitsForPerson(item: TurnItem): boolean {
  return (
    isActive(item.status) &&
    (item.type === "approval_request" || item.type === "user_input_request" || asksPerson(item))
  )
}

function liveRow(
  entries: readonly ProviderWorkEntry[],
  state: ProviderState,
  waiting: boolean,
): ProviderThinkingRow | ProviderWorkGroupRow {
  const thinking = thinkingRow(entries)
  if (thinking !== null) {
    return waiting ? thinking : { ...thinking, label: "Pensando", active: true }
  }
  const group = groupRow(entries)
  const last = entries.at(-1)
  if (group.active || last === undefined) return group
  if (waiting) return { ...group, summary: currentStep(last), step: last.kind }
  const item =
    last.status === "completed" && !hasFailed(last)
      ? state.items.find(({ id }) => id === last.id)
      : undefined
  const step = item === undefined ? null : workEntry({ ...item, status: "running" }, state)
  return {
    ...group,
    active: true,
    summary: step === null ? "Pensando" : currentStep(step),
    step: step?.kind ?? "thinking",
  }
}

function settledRow(entry: PlacedRow): PlacedRow {
  const { row, work } = entry
  if (row.kind === "provider-thinking" && row.active) {
    return { ...entry, row: { ...row, label: "Pensó", active: false } }
  }
  if (row.kind !== "provider-work-group" || !row.active || work === undefined) return entry
  const summary = summarizeWorkEntries(work)
  return { ...entry, row: { ...row, summary, active: false, step: null } }
}

function withLiveRow(rows: readonly PlacedRow[], state: ProviderState): readonly PlacedRow[] {
  const run = activeRun(state)
  if (run === undefined) return rows
  const items = state.items.filter((item) => item.runId === run.id)
  const waiting = run.status === "waiting" || items.some(waitsForPerson)
  const at = rows.findLastIndex(({ runId }) => runId === run.id)
  const work = rows[at]?.work
  if (work !== undefined) {
    const row = liveRow(work, state, waiting)
    return rows.map((entry, index) => {
      if (index === at) return { ...entry, row }
      return row.active ? settledRow(entry) : entry
    })
  }
  if (waiting || items.some(showsActivity)) return rows
  const row: ProviderRow = { kind: "provider-activity", id: "activity" }
  return rows.toSpliced(at === -1 ? rows.length : at + 1, 0, { row, runId: run.id })
}

interface TurnRow {
  readonly row: ProviderRow
  readonly index: number
}

function byRun<T extends { readonly runId: string }>(
  entries: readonly T[],
): ReadonlyMap<string, readonly T[]> {
  const runs = new Map<string, T[]>()
  for (const entry of entries) {
    const own = runs.get(entry.runId)
    if (own === undefined) runs.set(entry.runId, [entry])
    else own.push(entry)
  }
  return runs
}

function headerIndex(turn: readonly TurnRow[], end: number): number {
  const message = turn.find(({ row }) => row.kind === "provider-user")
  if (message !== undefined) return message.index + 1
  const first = turn.find(({ row }) => row.kind !== "provider-handoff")
  return first?.index ?? (turn.at(-1)?.index ?? end - 1) + 1
}

function withTurnHeaders(rows: readonly PlacedRow[], state: ProviderState): readonly ProviderRow[] {
  const turns = byRun(rows.map(({ row, runId }, index) => ({ row, runId, index })))
  const items = byRun(state.items)
  const active = activeRun(state)
  const latest = state.runOrder.findLast((runId) => state.runs[runId]?.status !== "queued")
  const headersAt = new Map<number, ProviderRow[]>()
  const answers = new Set<number>()
  for (const [runId, turn] of turns) {
    const run = state.runs[runId]
    const answer = turn.findLast(({ row }) => row.kind === "provider-assistant")
    if (answer !== undefined && (run === undefined || isTerminalRunStatus(run.status))) {
      answers.add(answer.index)
    }
  }
  for (const runId of state.runOrder) {
    const run = state.runs[runId]
    const turn = turns.get(runId) ?? []
    if (run === undefined) continue
    const ended = isTerminalRunStatus(run.status)
    if (ended ? turn.length === 0 : run !== active) continue
    const own = items.get(runId) ?? []
    const stopped = run.status === "interrupted" && runId === latest
    const header: ProviderTurnHeaderRow = {
      kind: "provider-turn-header",
      id: `turn:${runId}`,
      runId,
      ...(ended
        ? {
            label: turnHeaderLabel(run),
            folds: stopped
              ? []
              : foldedRowIds(
                  turn.map(({ row }) => row),
                  own,
                ),
          }
        : {
            label: "Trabajando",
            since: own.find(({ type }) => type === "user_message")?.startedAt ?? run.startedAt,
            folds: [],
          }),
    }
    const at = headerIndex(turn, rows.length)
    headersAt.set(at, [...(headersAt.get(at) ?? []), header])
  }
  const result: ProviderRow[] = []
  rows.forEach(({ row }, index) => {
    result.push(
      ...(headersAt.get(index) ?? []),
      row.kind === "provider-assistant" && !answers.has(index) ? { ...row, at: null } : row,
    )
  })
  result.push(...(headersAt.get(rows.length) ?? []))
  return result
}

export function projectProviderRows(
  state: ProviderState,
  providers: readonly ProviderStatus[] = [],
): readonly ProviderRow[] {
  const rows: PlacedRow[] = []
  let work: ProviderWorkEntry[] = []
  let workRun = ""

  const flushWork = () => {
    if (work.length === 0) return
    rows.push({ row: thinkingRow(work) ?? groupRow(work), runId: workRun, work })
    work = []
  }

  for (const item of state.items) {
    if (asksPerson(item) || drawsNothing(item)) continue
    const entry = workEntry(item, state)
    if (entry !== null) {
      if (item.runId !== workRun) flushWork()
      work.push(entry)
      workRun = item.runId
      continue
    }
    flushWork()
    const row = standaloneRow(item, providers, state)
    if (row !== null) rows.push({ row, runId: item.runId })
  }
  flushWork()
  return withTurnHeaders(withLiveRow(rows, state), state)
}
