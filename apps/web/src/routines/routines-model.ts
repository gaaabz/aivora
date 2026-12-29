import {
  parseRoutines,
  ROUTINES_PATH,
  type Routine,
  type RoutineCommand,
  type RoutineOutcome,
} from "@aivora/contracts"

import { askBackend } from "@/media/library-api"

export type RoutinesAnswer =
  | { readonly ok: true; readonly routines: readonly Routine[] }
  | { readonly ok: false; readonly message: string }

export const WEEK: readonly (readonly [day: number, short: string, name: string])[] = [
  [1, "L", "lunes"],
  [2, "M", "martes"],
  [3, "X", "miércoles"],
  [4, "J", "jueves"],
  [5, "V", "viernes"],
  [6, "S", "sábado"],
  [0, "D", "domingo"],
]

export async function askRoutines(command?: RoutineCommand): Promise<RoutinesAnswer> {
  try {
    const response = await askBackend(
      ROUTINES_PATH,
      command === undefined
        ? {}
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(command),
          },
    )
    const { routines, message } = (await response.json()) as {
      routines?: unknown
      message?: unknown
    }
    const parsed = response.ok ? parseRoutines(routines) : undefined
    if (parsed !== undefined) return { ok: true, routines: parsed }
    return {
      ok: false,
      message: typeof message === "string" ? message : "Las rutinas no se pudieron leer.",
    }
  } catch {
    return { ok: false, message: "No se pudo contactar con el backend." }
  }
}

export function scheduleText({ days, time }: Pick<Routine, "days" | "time">): string {
  if (days.length === 7) return `Todos los días a las ${time}`
  const names = WEEK.filter(([day]) => days.includes(day)).map(([, , name]) => name)
  const last = names.at(-1) ?? ""
  const joined = names.length < 2 ? last : `${names.slice(0, -1).join(", ")} y ${last}`
  return `${joined.charAt(0).toUpperCase()}${joined.slice(1)} a las ${time}`
}

export function nextSlot(
  { days, time }: Pick<Routine, "days" | "time">,
  now: number,
): number | undefined {
  const [hours = 0, minutes = 0] = time.split(":").map(Number)
  const today = new Date(now)
  for (let ahead = 0; ahead <= 7; ahead += 1) {
    const slot = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() + ahead,
      hours,
      minutes,
    )
    if (slot.getTime() > now && days.includes(slot.getDay())) return slot.getTime()
  }
  return undefined
}

export function outcomeText({ at, result, message }: RoutineOutcome): string {
  const when = new Date(at).toLocaleString("es", { dateStyle: "medium", timeStyle: "short" })
  switch (result) {
    case "started":
      return `Última vez: ${when}`
    case "tried":
      return `Última prueba: ${when}`
    case "failed":
      return `No pudo empezar (${when}): ${message ?? "error desconocido"}`
    case "missed":
      return `No se hizo la de ${when}: Aivora estaba cerrada o el equipo en reposo.`
    case "busy":
      return `No se hizo la de ${when}: la anterior seguía trabajando.`
  }
}
