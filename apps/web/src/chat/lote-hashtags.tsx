import { LOTE_LIMITS } from "@aivora/contracts"
import { XIcon } from "lucide-react"
import { type JSX, type KeyboardEvent, useRef } from "react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { addTag, type PieceFields } from "@/lotes/piece-drafts"

const ADD_KEYS = new Set(["Enter", ",", " "])

export interface LoteHashtagsProps {
  readonly tags: readonly string[]
  readonly draft: string
  readonly suggested?: readonly string[]
  readonly onChange: (fields: Partial<PieceFields>) => void
}

export function LoteHashtags({
  tags,
  draft,
  suggested = [],
  onChange,
}: LoteHashtagsProps): JSX.Element {
  const input = useRef<HTMLInputElement>(null)
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (!ADD_KEYS.has(event.key) || event.nativeEvent.isComposing) return
    event.preventDefault()
    if (tags.length < LOTE_LIMITS.hashtags) onChange({ hashtags: addTag(tags, draft), tag: "" })
  }
  return (
    <div data-screen-label="Hashtags" className="flex flex-none flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="font-medium text-[#D4D4D8]">Hashtags</span>
        <span className="font-mono text-xs text-(--ink-250)">
          {`${tags.length} / ${LOTE_LIMITS.hashtags}`}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-line-1 bg-[#131315] p-2 focus-within:border-white/30">
        {tags.map((tag) => (
          <Badge
            key={tag}
            data-slot-name="lote-hashtag"
            className="h-8 max-w-full gap-1 rounded-full border-0 bg-info-tint pr-0 pl-3 text-xs font-normal text-info-soft"
          >
            <span className="truncate">{tag}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Quitar ${tag}`}
              title="Quitar"
              onClick={() => {
                onChange({ hashtags: tags.filter((current) => current !== tag) })
                input.current?.focus()
              }}
              className="size-8 rounded-full text-inherit hover:bg-[rgba(96,165,250,0.2)] hover:text-inherit"
            >
              <XIcon aria-hidden="true" strokeWidth={2.4} className="size-3" />
            </Button>
          </Badge>
        ))}
        <Input
          ref={input}
          value={draft}
          onChange={(event) => onChange({ tag: event.target.value })}
          onKeyDown={onKeyDown}
          placeholder="Añadir hashtag…"
          aria-label="Añadir hashtag…"
          className="h-8 min-w-28 flex-1 rounded-none border-0 bg-transparent px-0 py-0 text-[#EDEDEF] shadow-none focus-visible:ring-0 dark:bg-transparent"
        />
      </div>
      {suggested.length === 0 || tags.length >= LOTE_LIMITS.hashtags ? null : (
        <div data-slot-name="lote-suggested" className="flex flex-wrap items-center gap-1">
          <span className="mr-1 text-xs text-(--ink-250)">Usados con este cliente</span>
          {suggested.map((tag) => (
            <Button
              key={tag}
              type="button"
              variant="outline"
              size="xs"
              aria-label={`Añadir ${tag}`}
              onClick={() => onChange({ hashtags: addTag(tags, tag) })}
              className="h-8 max-w-full rounded-full px-3 font-normal text-(--ink-200)"
            >
              <span className="truncate">{`+ ${tag}`}</span>
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}
