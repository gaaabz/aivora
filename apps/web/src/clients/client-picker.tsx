import type { Client } from "@aivora/contracts"
import { Check, Plus, UserRoundX, UsersRound } from "lucide-react"
import type { ComponentProps, JSX, ReactNode } from "react"
import { useRef, useState } from "react"

import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

import { ClientAvatar } from "./client-avatar"
import {
  ALL_CLIENTS,
  ALL_CLIENTS_LABEL,
  matchClient,
  NO_CLIENT,
  NO_CLIENT_LABEL,
} from "./client-choice"

const ITEM_CLASS =
  "h-8 gap-3 rounded-lg px-3 py-0 text-sm font-medium data-[selected=true]:bg-surface-selected"

export interface ClientPickerBodyProps {
  readonly clients: readonly Client[]
  readonly selectedId: string
  readonly title: string
  readonly withAll?: boolean
  readonly onPick: (id: string) => void
  readonly onCreate?: (() => void) | undefined
}

export function ClientPickerBody({
  clients,
  selectedId,
  title,
  withAll = false,
  onPick,
  onCreate,
}: ClientPickerBodyProps): JSX.Element {
  const option = (id: string, label: string, icon: ReactNode): JSX.Element => (
    <CommandItem
      key={id}
      value={id}
      keywords={[label]}
      onSelect={() => onPick(id)}
      className={ITEM_CLASS}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {id === selectedId ? (
        <>
          <Check strokeWidth={2.2} aria-hidden="true" className="size-4 text-(--ink-100)" />
          <span className="sr-only">(elegido)</span>
        </>
      ) : null}
    </CommandItem>
  )
  return (
    <Command
      label={title}
      filter={matchClient}
      defaultValue={selectedId}
      className="h-auto rounded-none bg-transparent"
    >
      <span className="px-3 pt-2 pb-1 text-xs text-(--ink-250)">{title}</span>
      <CommandInput placeholder="Buscar cliente…" className="h-9 py-0 text-sm" />
      <CommandList className="max-h-[264px] p-1">
        <CommandEmpty className="py-4 text-center text-sm text-(--ink-250)">
          Sin resultados.
        </CommandEmpty>
        {withAll
          ? option(
              ALL_CLIENTS,
              ALL_CLIENTS_LABEL,
              <UsersRound strokeWidth={1.8} aria-hidden="true" className="mx-1 size-4" />,
            )
          : null}
        {option(
          NO_CLIENT,
          NO_CLIENT_LABEL,
          <UserRoundX strokeWidth={1.8} aria-hidden="true" className="mx-1 size-4" />,
        )}
        {clients.map((client) => option(client.id, client.name, <ClientAvatar client={client} />))}
        {onCreate === undefined ? null : (
          <>
            <CommandSeparator alwaysRender className="my-1" />
            <CommandItem forceMount value=":create" onSelect={onCreate} className={ITEM_CLASS}>
              <Plus strokeWidth={2} aria-hidden="true" className="mx-1 size-4" />
              Crear cliente
            </CommandItem>
          </>
        )}
      </CommandList>
    </Command>
  )
}

export interface ClientPickerProps extends ClientPickerBodyProps {
  readonly children: JSX.Element
  readonly side?: ComponentProps<typeof PopoverContent>["side"]
  readonly align?: ComponentProps<typeof PopoverContent>["align"]
  readonly onPicked?: () => void
}

export function ClientPicker({
  children,
  side = "bottom",
  align = "start",
  onPicked,
  onPick,
  onCreate,
  ...body
}: ClientPickerProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const afterClose = useRef<(() => void) | undefined>(undefined)
  const close = (then: (() => void) | undefined): void => {
    afterClose.current = then
    setOpen(false)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        side={side}
        align={align}
        aria-label={body.title}
        className="w-[280px] rounded-xl border-line-3 bg-popover p-2 shadow-[0_16px_40px_rgba(0,0,0,0.55)]"
        onCloseAutoFocus={(event) => {
          const then = afterClose.current
          afterClose.current = undefined
          if (then === undefined) return
          event.preventDefault()
          then()
        }}
      >
        <ClientPickerBody
          {...body}
          onPick={(id) => {
            onPick(id)
            close(onPicked)
          }}
          onCreate={onCreate === undefined ? undefined : () => close(onCreate)}
        />
      </PopoverContent>
    </Popover>
  )
}
