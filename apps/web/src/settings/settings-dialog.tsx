import { Search, X } from "lucide-react"
import {
  createContext,
  type JSX,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react"

import { useBrands } from "@/clients/brand/brand-store"
import { useClients } from "@/clients/clients-context"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { cn } from "@/lib/utils"

import { type NetworkTarget, OpenNetwork } from "./open-network"
import {
  type ClientTarget,
  DEFAULT_SETTINGS_PANE,
  filterSettingsNav,
  type SettingsPaneId,
  settingsPaneTitle,
} from "./settings-nav"
import { SettingsPane } from "./settings-pane"

export interface SettingsBodyProps {
  readonly pane: SettingsPaneId
  readonly onPaneChange: (pane: SettingsPaneId) => void
  readonly initialQuery?: string
  readonly initialClient?: ClientTarget | null
  readonly onOpenNetwork?: (target: NetworkTarget) => void
}

export function SettingsBody({
  pane,
  onPaneChange,
  initialQuery = "",
  initialClient = null,
  onOpenNetwork,
}: SettingsBodyProps): JSX.Element {
  const [query, setQuery] = useState(initialQuery)
  const [client, setClient] = useState(initialClient)
  const { clients } = useClients()
  const scroll = useRef<HTMLDivElement>(null)
  const groups = filterSettingsNav(query)
  const clientName =
    pane === "clients" ? clients.find(({ id }) => id === client?.clientId)?.name : undefined
  const goTo = (next: SettingsPaneId): void => {
    setClient(null)
    onPaneChange(next)
  }

  useEffect(() => {
    void window.aivora?.browser?.setBounds?.(null).catch(() => undefined)
    return () => {
      window.dispatchEvent(new Event("resize"))
    }
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: each page starts at the top
  useEffect(() => {
    scroll.current?.scrollTo(0, 0)
  }, [pane, client])

  return (
    <div className="flex h-full min-h-0 w-full phone:flex-col">
      <nav
        aria-label="Ajustes"
        className="flex w-60 flex-none flex-col gap-1 overflow-y-auto border-r border-white/6 bg-[#0C0C0E] px-3 py-3 phone:h-44 phone:w-auto phone:border-r-0 phone:border-b"
      >
        <InputGroup className="mb-2 h-9 rounded-lg border-white/6 bg-[#151517]">
          <InputGroupAddon className="pl-3 text-(--ink-250)">
            <Search strokeWidth={1.8} aria-hidden="true" className="size-4" />
          </InputGroupAddon>
          <InputGroupInput
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Buscar ajustes"
            aria-label="Buscar ajustes"
            className="placeholder:text-(--ink-250)"
          />
        </InputGroup>
        {groups.map((group) => (
          <div key={group.label} className="mb-4 flex flex-col gap-1">
            <div className="px-3 pt-2 pb-1 text-xs font-medium text-(--ink-250)">{group.label}</div>
            {group.items.map((item) => {
              const active = item.id === pane
              return (
                <Button
                  key={item.id}
                  type="button"
                  variant="ghost"
                  aria-current={active ? "page" : undefined}
                  onClick={() => goTo(item.id)}
                  className={cn(
                    "h-8 justify-start rounded-lg px-3 text-sm font-normal text-[#A1A1AA] hover:bg-[#18181B] hover:text-[#A1A1AA]",
                    active && "bg-[#1A1A1D] text-[#EDEDEF] hover:text-[#EDEDEF]",
                  )}
                >
                  {item.label}
                </Button>
              )
            })}
          </div>
        ))}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col phone:min-h-0">
        <div className="flex h-14 flex-none items-center gap-2 border-b border-white/5 pr-4 pl-7 phone:pl-4">
          <span className="text-(--ink-250)">Ajustes</span>
          <span className="text-(--ink-250)">/</span>
          {clientName === undefined ? (
            <span className="font-medium">{settingsPaneTitle(pane)}</span>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setClient(null)}
                className="-mx-1 h-7 rounded-md px-1 text-sm font-normal text-(--ink-250)"
              >
                {settingsPaneTitle(pane)}
              </Button>
              <span className="text-(--ink-250)">/</span>
              <span className="min-w-0 truncate font-medium">{clientName}</span>
            </>
          )}
          <div className="flex-1" />
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Cerrar"
              className="size-8 rounded-[7px] text-(--ink-250) hover:bg-[#1C1C1F]"
            >
              <X strokeWidth={2} aria-hidden="true" className="size-4" />
            </Button>
          </DialogClose>
        </div>
        <div ref={scroll} className="flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-full flex-col gap-8 px-8 pt-6 pb-8 phone:px-4">
            <SettingsPane
              pane={pane}
              client={client}
              onClient={setClient}
              onPaneChange={goTo}
              onOpenNetwork={onOpenNetwork}
            />
          </div>
        </div>
      </div>
    </div>
  )
}

export const SettingsTrigger = DialogTrigger

const OpenClientContext = createContext<(target: ClientTarget) => void>(() => undefined)

export function useOpenClientSettings(): (target: ClientTarget) => void {
  return useContext(OpenClientContext)
}

export function SettingsDialog({
  initialPane,
  children,
}: {
  readonly initialPane?: SettingsPaneId
  readonly children: ReactNode
}): JSX.Element {
  const [pane, setPane] = useState<SettingsPaneId>(initialPane ?? DEFAULT_SETTINGS_PANE)
  const [open, setOpen] = useState(false)
  const [client, setClient] = useState<ClientTarget | null>(null)
  const opener = useRef<Element | null>(null)
  const [network, setNetwork] = useState<NetworkTarget | null>(null)
  const { open: brand } = useBrands()
  useEffect(() => {
    if (brand !== null) setOpen(false)
  }, [brand])
  const openClient = useCallback((target: ClientTarget) => {
    opener.current = document.activeElement
    setPane("clients")
    setClient(target)
    setOpen(true)
  }, [])

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          opener.current = null
          setClient(null)
          if (initialPane !== undefined) setPane(initialPane)
        }
        setOpen(next)
      }}
    >
      <OpenClientContext.Provider value={openClient}>{children}</OpenClientContext.Provider>
      {network === null ? null : <OpenNetwork target={network} onOpened={() => setNetwork(null)} />}
      <DialogContent
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          if (!(opener.current instanceof HTMLElement)) return
          event.preventDefault()
          opener.current.focus()
        }}
        className="flex h-[min(760px,88vh)] w-[min(1280px,94vw)] max-w-none gap-0 overflow-hidden rounded-2xl border-white/8 bg-[#0F0F11] p-0 shadow-[0_30px_80px_rgba(0,0,0,0.6)] sm:max-w-none"
      >
        <DialogTitle className="sr-only">Ajustes</DialogTitle>
        <DialogDescription className="sr-only">{settingsPaneTitle(pane)}</DialogDescription>
        <SettingsBody
          pane={pane}
          initialClient={client}
          onPaneChange={setPane}
          onOpenNetwork={setNetwork}
        />
      </DialogContent>
    </Dialog>
  )
}
