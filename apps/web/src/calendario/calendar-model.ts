import type {
  Client,
  Piece,
  PieceFormat,
  PieceMedia,
  PieceNetwork,
  PieceStatus,
} from "@aivora/contracts"

export type CalendarClient = Pick<Client, "id" | "name" | "initials" | "color">

export interface CalendarEvent {
  readonly id: string
  readonly piece: Piece
  readonly client: CalendarClient | undefined
  readonly network: PieceNetwork
  readonly status: PieceStatus
  readonly date: string | undefined
  readonly time: string
  readonly title: string
  readonly format: string
  readonly aspect: string
  readonly caption: string
}

export interface StatusMeta {
  readonly label: string
  readonly color: string
  readonly background: string
}

export const STATUS: Readonly<Record<PieceStatus, StatusMeta>> = {
  draft: { label: "Borrador", color: "#FBBF24", background: "rgba(251,191,36,0.12)" },
  approved: { label: "Aprobada", color: "#60A5FA", background: "rgba(96,165,250,0.12)" },
  scheduled: { label: "Programada", color: "#A1A1AA", background: "#1C1C1F" },
  scheduled_in_meta: {
    label: "Programada en Meta",
    color: "#4ADE80",
    background: "rgba(74,222,128,0.12)",
  },
  published: { label: "Publicada", color: "#4ADE80", background: "rgba(74,222,128,0.12)" },
  failed: { label: "Fallida", color: "#F87171", background: "rgba(248,113,113,0.12)" },
  doubtful: { label: "Por comprobar", color: "#FB923C", background: "rgba(251,146,60,0.12)" },
}

export type CalendarView = "dia" | "semana" | "mes" | "lista" | "tablero"

export const CALENDAR_VIEWS: readonly { readonly id: CalendarView; readonly label: string }[] = [
  { id: "dia", label: "Día" },
  { id: "semana", label: "Semana" },
  { id: "mes", label: "Mes" },
  { id: "lista", label: "Lista" },
  { id: "tablero", label: "Tablero" },
]

const MONTHS = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
] as const

export const WEEKDAYS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"] as const

export function shortDate(date: Date): string {
  return `${date.getDate()} ${MONTHS[date.getMonth()]?.slice(0, 3).toLowerCase()}`
}

export function weekStart(anchor: Date): Date {
  const offset = (anchor.getDay() + 6) % 7
  return new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - offset)
}

export function periodLabel(view: CalendarView, anchor: Date): string {
  if (view === "dia") {
    return `${WEEKDAYS[anchor.getDay()]} ${anchor.getDate()} ${MONTHS[anchor.getMonth()]?.toLowerCase()} ${anchor.getFullYear()}`
  }
  if (view === "semana") {
    const start = weekStart(anchor)
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6)
    return `${shortDate(start)} – ${shortDate(end)} ${end.getFullYear()}`
  }
  return `${MONTHS[anchor.getMonth()]} ${anchor.getFullYear()}`
}

export function shiftPeriod(view: CalendarView, anchor: Date, step: -1 | 1): Date {
  if (view === "dia") {
    return new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + step)
  }
  if (view === "semana") {
    return new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + 7 * step)
  }
  return new Date(anchor.getFullYear(), anchor.getMonth() + step, 1)
}

export function navTitles(view: CalendarView): { readonly prev: string; readonly next: string } {
  const unit = view === "dia" ? "Día" : view === "semana" ? "Semana" : "Mes"
  return { prev: `${unit} anterior`, next: `${unit} siguiente` }
}

const FORMATS: Readonly<Record<PieceFormat, { readonly label: string; readonly aspect: string }>> =
  {
    post: { label: "Post", aspect: "1 / 1" },
    carousel: { label: "Carrusel", aspect: "4 / 5" },
    story: { label: "Story", aspect: "9 / 16" },
    video: { label: "Video", aspect: "9 / 16" },
  }

const MAX_RATIO_TERM = 21

export function ratioLabel({ width, height }: Pick<PieceMedia, "width" | "height">): string {
  let [divisor, rest] = [width, height]
  while (rest !== 0) [divisor, rest] = [rest, divisor % rest]
  const terms = [width / divisor, height / divisor] as const
  return Math.max(...terms) > MAX_RATIO_TERM ? `${width}×${height}` : terms.join(":")
}

function byDate(a: CalendarEvent, b: CalendarEvent): number {
  return `${a.date ?? "9999"} ${a.time}`.localeCompare(`${b.date ?? "9999"} ${b.time}`)
}

export function calendarEvents(
  pieces: readonly Piece[],
  clients: readonly CalendarClient[],
): readonly CalendarEvent[] {
  return pieces
    .map((piece): CalendarEvent => {
      const { label, aspect } = FORMATS[piece.format]
      const media = piece.media[0]
      return {
        id: piece.id,
        piece,
        client: clients.find((client) => client.id === piece.clientId),
        network: piece.network,
        status: piece.status,
        date: piece.schedule?.date,
        time: piece.schedule?.time ?? "",
        title:
          piece.text
            .split("\n")
            .map((line) => line.trim())
            .find((line) => line !== "") ?? "Sin texto",
        format: media === undefined ? label : `${label} · ${ratioLabel(media)}`,
        aspect: media === undefined ? aspect : `${media.width} / ${media.height}`,
        caption: [piece.text, piece.hashtags.join(" ")].filter((part) => part !== "").join("\n\n"),
      }
    })
    .sort(byDate)
}
