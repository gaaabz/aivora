import type { UserQuestion, UserQuestionOption } from "@aivora/contracts"
import { Check, ChevronLeft, X } from "lucide-react"
import type { JSX, ReactNode } from "react"
import { useEffect, useRef, useState } from "react"

import { MessageResponse } from "@/components/ai-elements/message"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { cn } from "@/lib/utils"
import { StoredImage } from "@/media/piece-image"

import { type AskState, currentQuestion, isOptionSelected, pressedDigit } from "./ask-state"
import { BrowserRequestCard } from "./browser-request"
import { AGENT_GOES_ON, InstallRequestCard } from "./install-request"
import { focusComposer } from "./new-chat-context"
import type { AgentAsk } from "./use-agent-ask"

export const ATTACHED_CARD =
  "mx-4 -mb-4 rounded-t-2xl border border-b-0 border-line-3 bg-surface-input pb-4"
export const ASK_TITLE = "El agente necesita tu respuesta"
export const ASK_OTHER_PLACEHOLDER = "Escribe otra respuesta…"
export const ASK_CLOSED_PLACEHOLDER = "Elige una de las opciones"
export const ASK_WAIT_PLACEHOLDER = "El agente te espera para seguir"
export const ASK_HINT = "Pulsa un número para elegir · Alt + número mientras escribes"
export const ASK_ATTACHMENTS_MESSAGE =
  "Los adjuntos no van con la respuesta. Se quedan aquí para tu próximo mensaje."
export const ASK_LOST_MESSAGE =
  "Esta pregunta ya no se puede responder. Detén la respuesta y escribe un mensaje para seguir."
export const ASK_DISMISS_LABEL = "Descartar la pregunta sin responder"
export const ASK_BACK_LABEL = "Pregunta anterior"

const MULTI_HINT = "Puedes elegir varias."
const OVERLAYS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'

const ROW =
  "flex h-auto w-full min-w-0 shrink items-start gap-3 rounded-md px-3 py-2 text-left text-sm font-normal whitespace-normal transition-colors hover:bg-surface-hover data-[state=on]:bg-surface-hover"
const ITEM =
  "data-[spacing=0]:rounded-md data-[spacing=0]:first:rounded-md data-[spacing=0]:last:rounded-md"

function OptionBody({
  option,
  index,
  children,
}: {
  readonly option: UserQuestionOption
  readonly index: number
  readonly children: ReactNode
}): JSX.Element {
  const { label, description, image, color } = option
  return (
    <>
      <span className="flex h-6 flex-none items-center">{children}</span>
      {color === undefined ? null : (
        <span
          aria-hidden="true"
          data-slot-name="option-color"
          className="size-6 flex-none rounded-sm border border-line-strong"
          style={{ background: color }}
        />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        {image === undefined ? null : (
          <StoredImage target={image} className="mb-2 h-32 w-full rounded-sm bg-surface-media" />
        )}
        <span className="font-medium wrap-anywhere text-foreground">{label}</span>
        {description === "" ? null : (
          <span className="text-xs wrap-anywhere text-(--ink-200)">{description}</span>
        )}
      </span>
      <span
        aria-hidden="true"
        className="flex h-6 w-5 flex-none items-center justify-center font-mono text-xs text-(--ink-250)"
      >
        {index + 1}
      </span>
    </>
  )
}

interface OptionsProps {
  readonly question: UserQuestion
  readonly state: AskState
  readonly disabled: boolean
  readonly className: string
  readonly onPick: (option: number) => void
  readonly onFocusOption: (option: number | null) => void
}

function SingleOptions({
  question,
  state,
  disabled,
  className,
  onPick,
  onFocusOption,
}: OptionsProps): JSX.Element {
  const draft = state.drafts[question.id]
  const selected = question.options.findIndex((_, index) =>
    isOptionSelected(question, draft, index),
  )
  return (
    <ToggleGroup
      type="single"
      value={selected < 0 ? "" : String(selected)}
      onValueChange={(value) => onPick(value === "" ? selected : Number(value))}
      disabled={disabled}
      aria-label={question.question}
      className={cn("w-full items-stretch rounded-none", className)}
    >
      {question.options.map((option, index) => (
        <ToggleGroupItem
          key={option.label}
          value={String(index)}
          data-ask-option
          onFocus={() => onFocusOption(index)}
          onBlur={() => onFocusOption(null)}
          className={cn(ROW, ITEM)}
        >
          <OptionBody option={option} index={index}>
            <span
              aria-hidden="true"
              className={cn(
                "flex size-4 items-center justify-center rounded-full border",
                selected === index
                  ? "border-brand bg-brand text-(--ink-950)"
                  : "border-(--ink-300)",
              )}
            >
              {selected === index ? (
                <Check strokeWidth={3.2} aria-hidden="true" className="size-3" />
              ) : null}
            </span>
          </OptionBody>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

function MultiOptions({
  question,
  state,
  disabled,
  className,
  onPick,
  onFocusOption,
}: OptionsProps): JSX.Element {
  const draft = state.drafts[question.id]
  return (
    <fieldset
      aria-label={question.question}
      className={cn("m-0 w-full min-w-0 border-0 p-0", className)}
    >
      {question.options.map((option, index) => {
        const checked = isOptionSelected(question, draft, index)
        const id = `ask-${question.id}-${index}`
        return (
          <Label
            key={option.label}
            htmlFor={id}
            data-state={checked ? "on" : "off"}
            className={cn(ROW, "cursor-pointer")}
          >
            <OptionBody option={option} index={index}>
              <Checkbox
                id={id}
                data-ask-option
                checked={checked}
                disabled={disabled}
                onCheckedChange={() => onPick(index)}
                onFocus={() => onFocusOption(index)}
                onBlur={() => onFocusOption(null)}
                aria-label={option.label}
                className="size-4 rounded-xs border-(--ink-300) bg-transparent shadow-none data-[state=checked]:border-brand data-[state=checked]:bg-brand data-[state=checked]:text-(--ink-950) dark:bg-transparent dark:data-[state=checked]:bg-brand"
              />
            </OptionBody>
          </Label>
        )
      })}
    </fieldset>
  )
}

export interface AgentQuestionViewProps {
  readonly ask: AgentAsk
  readonly focusedOption?: number | null
  readonly onFocusOption?: (option: number | null) => void
}

const noop = (): void => undefined

export function AgentQuestionView({
  ask,
  focusedOption = null,
  onFocusOption = noop,
}: AgentQuestionViewProps): JSX.Element | null {
  const { questions, state, isResponding, error } = ask
  const question = currentQuestion(questions, state)
  if (question === undefined) return null
  const preview = focusedOption === null ? undefined : question.options[focusedOption]?.preview
  const pictured = question.options.some(({ image }) => image !== undefined)
  const optionsProps: OptionsProps = {
    question,
    state,
    disabled: isResponding,
    className: pictured ? "grid grid-cols-2 gap-2" : "flex flex-col gap-1",
    onPick: ask.onPick,
    onFocusOption,
  }
  return (
    <section data-screen-label="Pregunta del agente" aria-label={ASK_TITLE}>
      <div className="flex min-h-10 items-center gap-2 pr-1 pl-4 text-xs text-(--ink-200)">
        {state.step > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={isResponding}
            onClick={ask.onBack}
            title={ASK_BACK_LABEL}
            aria-label={ASK_BACK_LABEL}
            className="-ml-3 size-8 rounded-md hover:bg-surface-hover"
          >
            <ChevronLeft strokeWidth={2} aria-hidden="true" className="size-4" />
          </Button>
        ) : null}
        <span className="min-w-0 flex-1 truncate">{question.header}</span>
        {questions.length > 1 ? (
          <span className="tabular-nums">{`${state.step + 1} de ${questions.length}`}</span>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={isResponding}
          onClick={ask.onDismiss}
          title={ASK_DISMISS_LABEL}
          aria-label={ASK_DISMISS_LABEL}
          className="size-8 rounded-md hover:bg-surface-hover"
        >
          <X strokeWidth={2} aria-hidden="true" className="size-4" />
        </Button>
      </div>
      <div
        key={question.id}
        data-slot-name="question-scroll"
        className="max-h-[min(384px,40dvh)] overflow-y-auto overscroll-contain px-1 pb-2"
      >
        <p role="status" className="m-0 px-3 text-sm wrap-anywhere text-foreground">
          {question.question}
        </p>
        {question.multiSelect ? (
          <p className="m-0 px-3 text-xs text-(--ink-200)">{MULTI_HINT}</p>
        ) : null}
        <div className="pt-2">
          {question.multiSelect ? (
            <MultiOptions {...optionsProps} />
          ) : (
            <SingleOptions {...optionsProps} />
          )}
        </div>
        {preview === undefined ? null : (
          <div
            data-slot-name="option-preview"
            className="mx-3 mt-2 border-t border-line-1 pt-2 text-xs text-(--ink-200)"
          >
            <MessageResponse>{preview}</MessageResponse>
          </div>
        )}
      </div>
      {error === null ? null : (
        <p role="alert" className="m-0 px-4 pb-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}

function LiveQuestion({ ask }: { readonly ask: AgentAsk }): JSX.Element {
  const panel = useRef<HTMLDivElement>(null)
  const [focusedOption, setFocusedOption] = useState<number | null>(null)
  const pick = useRef(ask.onPick)
  pick.current = ask.onPick
  const { step } = ask.state
  const shown = useRef(step)
  const count = ask.isResponding ? 0 : (ask.questions[step]?.options.length ?? 0)

  useEffect(() => {
    if (shown.current === step) return
    shown.current = step
    setFocusedOption(null)
    if (document.activeElement !== document.body) return
    const options = panel.current?.querySelectorAll<HTMLElement>("[data-ask-option]")
    const chosen = [...(options ?? [])].find((option) =>
      ["on", "checked"].includes(option.dataset.state ?? ""),
    )
    ;(chosen ?? options?.[0])?.focus()
  }, [step])

  useEffect(() => {
    const press = (event: KeyboardEvent): void => {
      const target = event.target instanceof HTMLElement ? event.target : null
      if (event.defaultPrevented || event.repeat || target?.closest(OVERLAYS)) return
      if (panel.current === null || panel.current.offsetParent === null) return
      const typing = target?.matches("input, textarea, [contenteditable=true]") === true
      const digit = pressedDigit(event, typing)
      if (digit === null || digit > count) return
      event.preventDefault()
      pick.current(digit - 1)
    }
    document.addEventListener("keydown", press)
    return () => document.removeEventListener("keydown", press)
  }, [count])

  return (
    <div ref={panel}>
      <AgentQuestionView ask={ask} focusedOption={focusedOption} onFocusOption={setFocusedOption} />
    </div>
  )
}

export function AttachedQuestion({ ask }: { readonly ask: AgentAsk | null }): JSX.Element | null {
  const last = useRef(ask)
  if (ask !== null) last.current = ask
  const [present, setPresent] = useState(ask !== null)
  if (ask !== null && !present) setPresent(true)
  const shown = ask ?? last.current
  if (!present || shown === null) return null
  const { browser, install } = shown.questions[0] ?? {}
  return (
    <div
      data-slot-name="agent-question"
      inert={ask === null}
      onAnimationEnd={(event) => {
        if (ask !== null || event.target !== event.currentTarget) return
        setPresent(false)
        if (document.activeElement === document.body) focusComposer()
      }}
      className={cn(
        ATTACHED_CARD,
        "duration-200 motion-reduce:[animation-duration:1ms]",
        ask === null
          ? "animate-out fade-out slide-out-to-bottom-2 fill-mode-forwards"
          : "animate-in fade-in slide-in-from-bottom-2",
      )}
    >
      {browser !== undefined ? (
        <BrowserRequestCard
          key={shown.requestId}
          request={browser}
          busy={shown.isResponding}
          error={shown.error}
          onDismiss={shown.onDismiss}
        />
      ) : install !== undefined ? (
        <InstallRequestCard
          key={shown.requestId}
          part={install.part}
          after={AGENT_GOES_ON}
          busy={shown.isResponding}
          error={shown.error}
          onDismiss={shown.onDismiss}
        />
      ) : (
        <LiveQuestion key={shown.requestId} ask={shown} />
      )}
    </div>
  )
}
