import { ChevronDown, UserRoundX } from "lucide-react"
import type { JSX, KeyboardEvent } from "react"

import { ClientAvatar } from "@/clients/client-avatar"
import { matchClient } from "@/clients/client-choice"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

import { type ClientOption, chosenOptions, clientChoiceLabel, toggled } from "./calendar-filters"

const TITLE = "Clientes del calendario"
const STACK_LIMIT = 3

export interface ClientChecklistProps {
  readonly options: readonly ClientOption[]
  readonly hidden: readonly string[]
  readonly onChange: (hidden: readonly string[]) => void
}

function OptionAvatar({ option }: { readonly option: ClientOption }): JSX.Element {
  if (option.client !== undefined) {
    return <ClientAvatar client={option.client} className="size-5" />
  }
  return (
    <span
      aria-hidden="true"
      className="flex size-5 flex-none items-center justify-center rounded-sm bg-surface-hover text-(--ink-250)"
    >
      <UserRoundX strokeWidth={1.8} className="size-3" />
    </span>
  )
}

function keepEnterOnButton(event: KeyboardEvent): void {
  if (event.key === "Enter") event.stopPropagation()
}

export function ClientChecklistBody({
  options,
  hidden,
  onChange,
}: ClientChecklistProps): JSX.Element {
  const bulk = (label: string, next: readonly string[]): JSX.Element => (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="px-2 font-normal text-muted-foreground"
      onKeyDown={keepEnterOnButton}
      onClick={() => onChange(next)}
    >
      {label}
    </Button>
  )
  return (
    <Command label={TITLE} filter={matchClient} className="h-auto rounded-none bg-transparent">
      <CommandInput placeholder="Buscar cliente…" className="h-9 py-0 text-sm" />
      <div className="flex items-center gap-1 px-3 py-1 text-xs text-(--ink-250)">
        <span role="status" className="flex-1">
          {`${chosenOptions(options, hidden).length} de ${options.length} seleccionados`}
        </span>
        {bulk("Todos", [])}
        {bulk(
          "Ninguno",
          options.map(({ id }) => id),
        )}
      </div>
      <CommandList label={TITLE} aria-multiselectable="true" className="max-h-[264px] px-1 pb-1">
        <CommandEmpty className="px-3 py-3 text-center text-xs text-(--ink-250)">
          {options.length === 0 ? "Todavía no hay clientes" : "Sin resultados"}
        </CommandEmpty>
        {options.map((option) => {
          const checked = !hidden.includes(option.id)
          return (
            <CommandItem
              key={option.id}
              value={option.id}
              keywords={[option.label]}
              aria-checked={checked}
              onSelect={() => onChange(toggled(hidden, option.id))}
              className="h-8 gap-2 rounded-lg px-2 py-0 data-[selected=true]:bg-surface-hover"
            >
              <Checkbox
                checked={checked}
                tabIndex={-1}
                aria-hidden="true"
                className="pointer-events-none [&_svg]:text-primary-foreground!"
              />
              <OptionAvatar option={option} />
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              <span className="text-xs text-(--ink-250)">
                {option.count}
                <span className="sr-only">{option.count === 1 ? " pieza" : " piezas"}</span>
              </span>
            </CommandItem>
          )
        })}
      </CommandList>
    </Command>
  )
}

export function ClientChecklist(props: ClientChecklistProps): JSX.Element {
  const label = clientChoiceLabel(props.options, props.hidden)
  const stack = chosenOptions(props.options, props.hidden).slice(0, STACK_LIMIT)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={`${TITLE}: ${label}`}
          data-slot-name="calendar-clients"
          className="h-8 min-w-0 max-w-60 gap-2 rounded-full bg-surface-block pr-3 pl-2 font-normal text-(--ink-150)"
        >
          {stack.length === 0 ? null : (
            <span className="flex flex-none gap-1">
              {stack.map((option) => (
                <OptionAvatar key={option.id} option={option} />
              ))}
            </span>
          )}
          <span className="truncate">{label}</span>
          <ChevronDown aria-hidden="true" className="size-3 text-(--ink-250)" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={TITLE}
        className="w-[280px] overflow-hidden rounded-[10px] border-line-3 p-0"
      >
        <ClientChecklistBody {...props} />
      </PopoverContent>
    </Popover>
  )
}
