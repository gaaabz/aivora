import {
  type Client,
  type CommandProvider,
  type MediaTarget,
  type MentionCommand,
  type MentionFiles,
  type PromptReference,
  REFERENCE_LIMITS,
  usedReferences,
} from "@aivora/contracts"
import {
  AudioLines,
  Cpu,
  FileText,
  Film,
  Image,
  type LucideIcon,
  Paperclip,
  Sparkles,
  SquarePen,
  SquareSlash,
} from "lucide-react"
import type { JSX, KeyboardEvent, RefObject } from "react"
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { useTouch } from "@/lib/use-media"
import { cn } from "@/lib/utils"
import { useNear } from "@/library/use-near"
import { StoredImage } from "@/media/piece-image"
import { loadSkillLibrary, type SkillEntry } from "@/settings/skill-library"

import {
  type AppCommand,
  type ComposerTrigger,
  commandGroups,
  detectTrigger,
  fileGroups,
  type MenuGroup,
  type MenuItem,
  PROVIDER_NAMES,
  withoutTrigger,
  withReference,
} from "./composer-menu-model"
import { findMentionFiles, readProviderCommands } from "./mentions-api"

const SEARCH_DELAY_MS = 120
const MENU_GAP = 24
const MIN_HEIGHT = 96

export const MENU_COPY = {
  files: "Archivos del cliente",
  commands: "Skills y comandos",
  searching: "Buscando archivos…",
  noClient: "Elige un cliente para mencionar sus archivos.",
  noFiles: "No hay archivos que coincidan.",
  noCommands: "No hay skills ni comandos que coincidan.",
  failed: "No se pudieron leer los archivos del cliente.",
  partial: "La carpeta es muy grande y solo se buscó en una parte.",
  full: `Un mensaje admite ${REFERENCE_LIMITS.count} referencias como máximo.`,
} as const

const APP_ICONS: Readonly<Record<AppCommand, LucideIcon>> = {
  "new-chat": SquarePen,
  model: Cpu,
  attach: Paperclip,
}
const FILE_ICONS = { image: Image, video: Film, audio: AudioLines, document: FileText } as const

function Thumbnail({ target }: { readonly target: MediaTarget }): JSX.Element {
  const { ref, near } = useNear<HTMLSpanElement>("composer-menu-list")
  return (
    <span ref={ref} className="size-4 shrink-0">
      {near ? <StoredImage target={target} className="size-4 rounded-xs object-cover" /> : null}
    </span>
  )
}

function MenuIcon({ item }: { readonly item: MenuItem }): JSX.Element {
  if (item.kind === "file") {
    const { type, mime, target } = item.file
    if (type === "image" && mime !== undefined && target.kind === "library") {
      return <Thumbnail target={{ clientId: target.clientId, id: target.id, mime }} />
    }
  }
  const Icon =
    item.kind === "app"
      ? APP_ICONS[item.command]
      : item.kind === "file"
        ? FILE_ICONS[item.file.type]
        : item.kind === "skill"
          ? Sparkles
          : SquareSlash
  return <Icon strokeWidth={1.8} aria-hidden="true" className="size-4 shrink-0 text-(--ink-250)" />
}

export interface ComposerMenuViewProps {
  readonly id: string
  readonly kind: ComposerTrigger["kind"]
  readonly groups: readonly MenuGroup[]
  readonly activeKey: string | undefined
  readonly note: string | null
  readonly maxHeight?: number
  readonly onHighlight: (key: string) => void
  readonly onChoose: (item: MenuItem) => void
}

function optionId(id: string, groups: readonly MenuGroup[], key: string | undefined) {
  const index = groups.flatMap(({ items }) => items).findIndex((item) => item.key === key)
  return index < 0 ? undefined : `${id}-${index}`
}

export function ComposerMenuView({
  id,
  kind,
  groups,
  activeKey,
  note,
  maxHeight,
  onHighlight,
  onChoose,
}: ComposerMenuViewProps): JSX.Element {
  const list = useRef<HTMLDivElement>(null)
  const active = optionId(id, groups, activeKey)
  useEffect(() => {
    if (active === undefined) return
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" })
  }, [active])
  return (
    <div
      data-slot-name="composer-menu"
      style={maxHeight === undefined ? undefined : { maxHeight }}
      className="absolute inset-x-[1.375rem] bottom-[calc(100%-1rem-1px)] z-10 flex flex-col overflow-hidden rounded-t-2xl border border-line-3 border-b-0 bg-popover pb-[calc(1rem+1px)] phone:inset-x-2"
    >
      <div
        ref={list}
        id={id}
        data-slot-name="composer-menu-list"
        role="listbox"
        aria-label={MENU_COPY[kind === "file" ? "files" : "commands"]}
        className={cn(
          "max-h-72 min-h-0 scroll-pt-8 scroll-pb-2 overflow-y-auto overscroll-contain p-2",
          groups.length === 0 && "hidden",
        )}
      >
        {groups.map((group) => (
          // biome-ignore lint/a11y/useSemanticElements: a listbox groups its options with this role
          <div key={group.key} role="group" aria-label={group.label}>
            <p
              aria-hidden="true"
              className="m-0 px-2 pt-1.5 pb-1 font-medium text-(--ink-250) text-xs"
            >
              {group.label}
            </p>
            {group.items.map((item) => (
              <button
                key={item.key}
                type="button"
                role="option"
                tabIndex={-1}
                id={optionId(id, groups, item.key)}
                aria-selected={item.key === activeKey}
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => onHighlight(item.key)}
                onClick={() => onChoose(item)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left touch:min-h-11",
                  item.key === activeKey && "bg-accent",
                )}
              >
                <MenuIcon item={item} />
                <span className="min-w-0 max-w-[45%] shrink-0 truncate font-medium text-(--ink-100) text-xs">
                  {item.name}
                </span>
                <span className="min-w-0 flex-1 truncate text-(--ink-250) text-xs">
                  {item.description}
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
      {note === null ? null : (
        <p role="status" className="m-0 px-5 py-3 text-(--ink-250) text-xs">
          {note}
        </p>
      )}
    </div>
  )
}

interface Found extends MentionFiles {
  readonly key: string
  readonly failed?: boolean
}

function useFiles(clientId: string | undefined, search: string | undefined) {
  const [found, setFound] = useState<Found | null>(null)
  const key = clientId === undefined || search === undefined ? null : `${clientId} ${search}`
  useEffect(() => {
    if (clientId === undefined || search === undefined) {
      setFound(null)
      return
    }
    const gone = new AbortController()
    const timer = setTimeout(() => {
      findMentionFiles(clientId, search, gone.signal)
        .catch(() => ({ files: [], partial: false, failed: true }))
        .then((answer) => {
          if (!gone.signal.aborted) setFound({ ...answer, key: `${clientId} ${search}` })
        })
    }, SEARCH_DELAY_MS)
    return () => {
      clearTimeout(timer)
      gone.abort()
    }
  }, [clientId, search])
  return { found, searching: key !== null && found?.key !== key }
}

interface Listed {
  readonly instanceId: string
  readonly commands: readonly MentionCommand[]
}

function useCommands(open: boolean, instanceId: string | undefined) {
  const [listed, setListed] = useState<Listed | null>(null)
  const [skills, setSkills] = useState<readonly SkillEntry[] | null>(null)
  useEffect(() => {
    if (!open || skills !== null) return
    loadSkillLibrary().then(
      ({ own, reviewed }) => setSkills([...own, ...reviewed]),
      () => setSkills([]),
    )
  }, [open, skills])
  useEffect(() => {
    if (!open || instanceId === undefined) return
    const gone = new AbortController()
    readProviderCommands(instanceId, gone.signal)
      .catch(() => [])
      .then((commands) => {
        if (!gone.signal.aborted) setListed({ instanceId, commands })
      })
    return () => gone.abort()
  }, [open, instanceId])
  const current = listed?.instanceId === instanceId ? listed : null
  return {
    skills: skills ?? [],
    commands: current?.commands ?? [],
    reading: skills === null || (instanceId !== undefined && current === null),
  }
}

export interface ComposerMenuOptions {
  readonly enabled: boolean
  readonly root: RefObject<HTMLElement | null>
  readonly draft: string
  readonly references: readonly PromptReference[]
  readonly client: Client | null
  readonly provider: CommandProvider | undefined
  readonly instanceId: string | undefined
  readonly hasModel: boolean
  readonly onDraft: (text: string, references?: readonly PromptReference[]) => void
  readonly onCommand: (command: AppCommand) => void
}

export interface ComposerMenu {
  readonly view: JSX.Element | null
  readonly input: {
    readonly "aria-autocomplete"?: "list"
    readonly "aria-controls"?: string
    readonly "aria-activedescendant"?: string
  }
  readonly onEdit: (text: string, cursor: number) => void
  readonly onCaret: (cursor: number) => void
  readonly onKey: (event: KeyboardEvent) => boolean
}

function useSpaceAbove(root: RefObject<HTMLElement | null>, open: boolean): number | undefined {
  const [space, setSpace] = useState<number>()
  useLayoutEffect(() => {
    const box = root.current
    if (!open || box === null) return
    const app = document.getElementById("root")
    const measure = (): void => {
      const top = Math.max(0, app?.getBoundingClientRect().top ?? 0)
      const above = box.getBoundingClientRect().top - top
      setSpace(Math.max(MIN_HEIGHT, above - MENU_GAP))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    if (app !== null) observer.observe(app)
    return () => observer.disconnect()
  }, [root, open])
  return space
}

export function useComposerMenu(options: ComposerMenuOptions): ComposerMenu {
  const { enabled, root, draft, references, client, provider, instanceId, hasModel } = options
  const id = useId()
  const touch = useTouch()
  const [trigger, setTrigger] = useState<ComposerTrigger | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [highlighted, setHighlighted] = useState<string>()
  const caret = useRef<number | null>(null)

  const live =
    enabled && trigger !== null && draft.startsWith(trigger.token, trigger.start) ? trigger : null
  const open = live !== null
  const search = live?.token.slice(1) ?? ""
  const full = usedReferences(draft, references).length >= REFERENCE_LIMITS.count
  const { found, searching } = useFiles(
    client?.id,
    live?.kind === "file" && !full ? search : undefined,
  )
  const { skills, commands, reading } = useCommands(
    live?.kind === "command",
    provider === undefined ? undefined : instanceId,
  )
  const space = useSpaceAbove(root, open)

  useLayoutEffect(() => {
    if (caret.current === null || draft === "") {
      caret.current = null
      return
    }
    const box = root.current?.querySelector("textarea")
    box?.focus()
    box?.setSelectionRange(caret.current, caret.current)
    caret.current = null
  }, [draft, root])

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      if (!root.current?.contains(event.target as Node)) setTrigger(null)
    }
    document.addEventListener("pointerdown", close, true)
    return () => document.removeEventListener("pointerdown", close, true)
  }, [open, root])

  const groups =
    live === null
      ? []
      : live.kind === "file"
        ? fileGroups(full ? [] : (found?.files ?? []))
        : commandGroups({
            search,
            atStart: draft.slice(0, live.start).trim() === "",
            hasModel,
            skills: client === null || full ? [] : skills,
            provider: full ? undefined : provider,
            commands,
          })
  const items = groups.flatMap((group) => group.items)
  const waiting = live?.kind === "file" ? searching : reading && items.length === 0
  const activeKey = (items.find(({ key }) => key === highlighted) ?? items[0])?.key

  const note = (): string | null => {
    if (full) return MENU_COPY.full
    if (live?.kind === "command") {
      if (items.length > 0) return null
      return reading
        ? `Leyendo los comandos${provider === undefined ? "" : ` de ${PROVIDER_NAMES[provider]}`}…`
        : MENU_COPY.noCommands
    }
    if (client === null) return MENU_COPY.noClient
    if (found?.failed === true) return MENU_COPY.failed
    if (items.length === 0) return searching ? MENU_COPY.searching : MENU_COPY.noFiles
    return found?.partial === true ? MENU_COPY.partial : null
  }

  const choose = (item: MenuItem): void => {
    if (live === null) return
    setTrigger(null)
    setHighlighted(undefined)
    if (item.kind === "app") {
      caret.current = live.start
      options.onDraft(withoutTrigger(draft, live))
      options.onCommand(item.command)
      return
    }
    const next = withReference({ text: draft, references }, live, item)
    caret.current = next.cursor
    options.onDraft(next.text, next.references)
  }

  const move = (step: number): void => {
    const index = items.findIndex(({ key }) => key === activeKey)
    setHighlighted(items[(index + step + items.length) % items.length]?.key)
  }

  return {
    view: open ? (
      <ComposerMenuView
        id={id}
        kind={live.kind}
        groups={groups}
        activeKey={activeKey}
        note={note()}
        {...(space === undefined ? {} : { maxHeight: space })}
        onHighlight={setHighlighted}
        onChoose={choose}
      />
    ) : null,
    input: open
      ? {
          "aria-autocomplete": "list",
          "aria-controls": id,
          "aria-activedescendant": optionId(id, groups, activeKey),
        }
      : {},
    onEdit(text, cursor) {
      const next = detectTrigger(text, cursor)
      const place = next === null ? null : `${next.kind} ${next.start}`
      if (place !== dismissed) setDismissed(null)
      setTrigger(place !== null && place === dismissed ? null : next)
      if (next?.token !== trigger?.token) setHighlighted(undefined)
    },
    onCaret(cursor) {
      setTrigger((current) =>
        current !== null && cursor !== current.start + current.token.length ? null : current,
      )
    },
    onKey(event) {
      if (live === null || event.nativeEvent.isComposing) return false
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false
      if (event.key === "Escape") {
        setDismissed(`${live.kind} ${live.start}`)
        setTrigger(null)
        return true
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (items.length === 0) return false
        move(event.key === "ArrowDown" ? 1 : -1)
        return true
      }
      if (event.key !== "Tab" && (event.key !== "Enter" || touch)) return false
      const active = items.find(({ key }) => key === activeKey)
      if (waiting) return true
      if (active === undefined) return false
      choose(active)
      return true
    },
  }
}
