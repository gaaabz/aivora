import { addDays } from "date-fns"
import { CalendarIcon, ClockIcon } from "lucide-react"
import { type JSX, useState } from "react"
import { es } from "react-day-picker/locale"

import { periodLabel, shortDate, WEEKDAYS } from "@/calendar/calendar-model"
import { detailWhen } from "@/calendar/publication-detail-model"
import { dateFromKey, dateKey, todayIn } from "@/calendar/today"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { cn } from "@/lib/utils"
import type { PieceFields } from "@/lotes/piece-drafts"

const QUICK_DAYS = [0, 1, 2, 3, 4, 5, 6] as const
const TIMES = ["09:00", "10:00", "12:00", "18:00", "19:00", "21:00"] as const
const DEFAULT_TIME = TIMES[0]
const WEEKDAY_INITIALS = ["D", "L", "M", "X", "J", "V", "S"] as const

const OPTION =
  "rounded-[8px] border border-line-1 bg-[#17171A] text-[#D4D4D8] hover:border-white/20 hover:bg-[#17171A] hover:text-[#D4D4D8] data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"

const NAV =
  "flex size-8 items-center justify-center rounded-[7px] text-[#A1A1AA] hover:bg-[#1C1C1F] hover:text-[#A1A1AA] aria-disabled:text-(--ink-350) aria-disabled:opacity-100 disabled:text-(--ink-350) disabled:opacity-100 [&_svg]:size-4"

const CALENDAR_CLASSES = {
  root: "w-full",
  month: "flex w-full flex-col gap-2",
  month_caption: "flex h-8 w-full items-center justify-center",
  caption_label: "text-sm font-medium text-[#E4E4E7]",
  button_previous: NAV,
  button_next: NAV,
  weekdays: "flex gap-1",
  weekday: "flex h-6 flex-1 items-center justify-center text-xs font-normal text-(--ink-250)",
  week: "mt-1 flex w-full gap-1",
  today: "bg-transparent",
  disabled: "opacity-100",
  day_button:
    "h-8 rounded-[7px] text-sm text-[#D4D4D8] hover:bg-[#1C1C1F] hover:text-[#D4D4D8] group-data-[today=true]/day:font-semibold group-data-[today=true]/day:text-brand disabled:text-(--ink-350) disabled:opacity-100 data-[selected-single=true]:font-semibold data-[selected-single=true]:text-primary-foreground! data-[selected-single=true]:hover:bg-primary",
}

export function scheduleLabel(date: string, time: string): string {
  if (date === "" && time === "") return "Sin fecha"
  return `${date === "" ? "Falta el día" : detailWhen(date)} · ${time === "" ? "falta la hora" : time}`
}

export interface LoteScheduleProps {
  readonly id: string
  readonly date: string
  readonly time: string
  readonly timeZone: string
  readonly initialOpen?: boolean
  readonly onChange: (fields: Partial<PieceFields>) => void
}

export function LoteSchedule({
  id,
  date,
  time,
  timeZone,
  initialOpen = false,
  onChange,
}: LoteScheduleProps): JSX.Element {
  const [open, setOpen] = useState(initialOpen)
  const [calendarOpen, setCalendarOpen] = useState(false)
  const today = dateFromKey(todayIn(timeZone))
  const days = QUICK_DAYS.map((offset) => addDays(today, offset))
  const selected = date === "" ? undefined : dateFromKey(date)
  const other = selected !== undefined && !days.some((day) => dateKey(day) === date)
  const custom = time !== "" && !TIMES.some((option) => option === time)
  const pickDay = (key: string): void =>
    onChange({ date: key, ...(time === "" ? { time: DEFAULT_TIME } : {}) })
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-screen-label="Schedule"
      className={cn(
        "flex flex-none flex-col overflow-hidden rounded-[10px] border bg-[#131315]",
        open ? "border-white/14" : "border-line-1",
      )}
    >
      <div className="flex items-center gap-3 px-3 py-3">
        <CalendarIcon aria-hidden="true" strokeWidth={1.8} className="size-4 text-(--ink-250)" />
        <div className="flex flex-1 flex-col gap-1">
          <span className="text-xs text-(--ink-250)">Se publica</span>
          <span data-slot-name="lote-schedule-label" className="text-[#E4E4E7]">
            {scheduleLabel(date, time)}
          </span>
        </div>
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            aria-label={open ? "Cerrar la fecha" : "Cambiar la fecha"}
            className="h-8 rounded-[6px] px-2 text-sm font-normal text-[#A1A1AA] hover:bg-surface-hover hover:text-[#EDEDEF]"
          >
            {open ? "Cerrar" : "Cambiar"}
          </Button>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="flex flex-col gap-3 border-t border-line-1 p-3">
        <div className="flex flex-col gap-2">
          <span className="text-xs text-(--ink-250)">Día</span>
          <div className="grid grid-cols-8 gap-1 phone:grid-cols-4">
            <ToggleGroup
              type="single"
              spacing={1}
              aria-label="Día"
              value={other ? "" : date}
              onValueChange={(value) => {
                if (value !== "") pickDay(value)
              }}
              className="col-span-7 grid w-full grid-cols-7 gap-1 phone:contents"
            >
              {days.map((day) => (
                <ToggleGroupItem
                  key={dateKey(day)}
                  value={dateKey(day)}
                  aria-label={detailWhen(dateKey(day))}
                  className={cn(OPTION, "flex h-14 min-w-0 flex-col gap-0 px-0")}
                >
                  <span className="text-xs opacity-80">{WEEKDAYS[day.getDay()]}</span>
                  <span className="text-sm font-semibold">{day.getDate()}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <Button
              type="button"
              variant="ghost"
              title="Elegir otra fecha"
              aria-label="Elegir otra fecha"
              aria-expanded={calendarOpen}
              onClick={() => setCalendarOpen((current) => !current)}
              className={cn(
                "flex h-14 flex-col gap-0 rounded-[8px] border px-0 font-normal hover:border-white/20",
                other
                  ? "border-primary bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground dark:hover:bg-primary"
                  : "border-line-1 bg-[#17171A] text-[#D4D4D8] hover:bg-[#17171A] hover:text-[#D4D4D8]",
              )}
            >
              <CalendarIcon aria-hidden="true" strokeWidth={1.8} className="size-4" />
              <span className="text-xs">
                {other && selected !== undefined ? shortDate(selected) : "Más"}
              </span>
            </Button>
          </div>
          {calendarOpen ? (
            <div
              data-slot-name="lote-calendar"
              className="rounded-[10px] border border-white/6 bg-[#0F0F11] p-3 phone:border-0 phone:p-0"
            >
              <Calendar
                mode="single"
                required
                locale={es}
                weekStartsOn={1}
                showOutsideDays={false}
                today={today}
                startMonth={today}
                disabled={{ before: today }}
                defaultMonth={selected === undefined || selected < today ? today : selected}
                selected={selected}
                onSelect={(day: Date) => pickDay(dateKey(day))}
                formatters={{
                  formatCaption: (month) => periodLabel("month", month),
                  formatWeekdayName: (day) => WEEKDAY_INITIALS[day.getDay()] ?? "",
                }}
                className="w-full bg-transparent p-0 [--cell-size:32px] touch:[--cell-size:42px]"
                classNames={CALENDAR_CLASSES}
              />
            </div>
          ) : null}
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-xs text-(--ink-250)">Hora</span>
          <ToggleGroup
            type="single"
            spacing={1}
            aria-label="Hora"
            value={custom ? "" : time}
            onValueChange={(value) => {
              if (value !== "") onChange({ time: value })
            }}
            className="grid w-full grid-cols-3 gap-1"
          >
            {TIMES.map((option) => (
              <ToggleGroupItem
                key={option}
                value={option}
                className={cn(OPTION, "h-8 px-0 font-mono text-sm")}
              >
                {option}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <div
            className={cn(
              "flex h-10 items-center gap-2 rounded-[8px] touch:h-auto border bg-[#17171A] pr-1 pl-3",
              custom ? "border-brand" : "border-line-1",
            )}
          >
            <ClockIcon aria-hidden="true" strokeWidth={2} className="size-4 text-(--ink-250)" />
            <label htmlFor={`lote-schedule-time-${id}`} className="flex-1 text-xs text-[#A1A1AA]">
              Otra hora
            </label>
            <Input
              id={`lote-schedule-time-${id}`}
              type="time"
              value={time}
              onChange={(event) => onChange({ time: event.target.value })}
              className="h-8 w-auto rounded-[6px] border-white/8 bg-[#0F0F11] px-2 font-mono text-[#EDEDEF] [color-scheme:dark]"
            />
          </div>
        </div>
        <span className="text-xs text-(--ink-250)">{`Zona horaria: ${timeZone}`}</span>
      </CollapsibleContent>
    </Collapsible>
  )
}
