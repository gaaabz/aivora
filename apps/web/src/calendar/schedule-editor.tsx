import type { PieceSchedule, PieceStatus } from "@aivora/contracts"
import { type JSX, useState } from "react"
import { es } from "react-day-picker/locale"

import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Input } from "@/components/ui/input"

import { detailWhen } from "./publication-detail-model"
import { dateFromKey, dateKey, localTimeZone, todayIn } from "./today"

const DEFAULT_TIME = "09:00"

export interface ScheduleEditorProps {
  readonly status: PieceStatus
  readonly schedule: PieceSchedule | undefined
  readonly busy: boolean
  readonly initialOpen?: boolean
  readonly onSave: (schedule: PieceSchedule) => void
}

export function ScheduleEditor({
  status,
  schedule,
  busy,
  initialOpen = false,
  onSave,
}: ScheduleEditorProps): JSX.Element {
  const [open, setOpen] = useState(initialOpen)
  const [date, setDate] = useState(schedule?.date)
  const [time, setTime] = useState(schedule?.time ?? DEFAULT_TIME)
  const timeZone = schedule?.timeZone ?? localTimeZone()
  if (!open) {
    return (
      <Button variant="outline" size="sm" disabled={busy} onClick={() => setOpen(true)}>
        {schedule === undefined ? "Elegir fecha" : "Cambiar fecha"}
      </Button>
    )
  }
  const programs = status === "approved" || status === "scheduled"
  const complete = date !== undefined && time !== ""
  const changed = date !== schedule?.date || time !== schedule?.time
  const today = dateFromKey(todayIn(timeZone))
  const selected = date === undefined ? undefined : dateFromKey(date)
  return (
    <div
      data-slot-name="schedule-editor"
      className="flex flex-col gap-3 rounded-[10px] border border-white/7 bg-[#0F0F11] p-3"
    >
      <Calendar
        mode="single"
        required
        locale={es}
        weekStartsOn={1}
        showOutsideDays={false}
        today={today}
        disabled={{ before: today }}
        defaultMonth={selected ?? today}
        selected={selected}
        onSelect={(day: Date) => setDate(dateKey(day))}
        className="w-full bg-transparent p-0"
      />
      <Input
        type="time"
        aria-label="Hora"
        value={time}
        onChange={(change) => setTime(change.target.value)}
      />
      {complete && changed ? (
        <p className="m-0 text-[#A1A1AA] text-xs">
          {programs
            ? `Quedará aprobada y programada el ${detailWhen(date)} a las ${time} (${timeZone}).`
            : `Quedará en borrador con fecha ${detailWhen(date)} a las ${time} (${timeZone}).`}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          className="flex-1"
          disabled={busy}
          onClick={() => setOpen(false)}
        >
          Cancelar
        </Button>
        <Button
          variant="secondary"
          size="sm"
          className="flex-1"
          disabled={busy || !complete || !changed}
          onClick={() => {
            if (complete) onSave({ date, time, timeZone })
          }}
        >
          {programs ? "Confirmar y programar" : "Guardar fecha"}
        </Button>
      </div>
    </div>
  )
}
