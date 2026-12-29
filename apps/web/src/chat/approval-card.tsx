import type { ApprovalOption, ApprovalRequestItem } from "@aivora/contracts"
import { EllipsisIcon, ShieldIcon, TriangleAlertIcon } from "lucide-react"
import type { JSX } from "react"

import { MessageResponse } from "@/components/ai-elements/message"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

import {
  APPROVAL_PENDING_LABEL,
  approvalLabel,
  approvalTitle,
  FULL_ACCESS_EXPLANATIONS,
  FULL_ACCESS_LINK,
  MORE_LABEL,
  MORE_OPTIONS_LABEL,
  needsScrollHint,
  optionLabel,
  outcomeLabel,
  responseForOption,
  SCROLL_HINT,
  splitOptions,
} from "./approval-model"
import type { RequestResponder, ResponderState, RespondToRequest } from "./use-request-responder"
import { useRequestResponder } from "./use-request-responder"

export type ApprovalViewState = ResponderState & { readonly isResponding: boolean }

export function selectOption(
  submit: RequestResponder["submit"],
  option: ApprovalOption,
): Promise<boolean> {
  return submit(responseForOption(option))
}

export function formatOutcomeTime(at: number): string {
  return new Date(at).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" })
}

function warningId(requestId: string, decision: string): string {
  return `approval-${requestId}-${decision}-warning`
}

function OptionButton({
  requestId,
  option,
  variant,
  disabled,
  onSelect,
}: {
  readonly requestId: string
  readonly option: ApprovalOption
  readonly variant: "default" | "secondary"
  readonly disabled: boolean
  readonly onSelect: (option: ApprovalOption) => void
}): JSX.Element {
  const label = optionLabel(option)
  const button = (
    <Button
      type="button"
      size="sm"
      variant={variant}
      disabled={disabled}
      aria-describedby={
        option.warning === undefined ? undefined : warningId(requestId, option.decision)
      }
      onClick={() => onSelect(option)}
    >
      {option.warning === undefined ? null : <TriangleAlertIcon aria-hidden="true" />}
      {label}
    </Button>
  )
  if (option.warning === undefined) return button
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent>{option.warning}</TooltipContent>
      </Tooltip>
      <span
        id={warningId(requestId, option.decision)}
        className="sr-only touch:not-sr-only touch:basis-full touch:text-xs"
      >
        {option.warning}
      </span>
    </>
  )
}

function MoreMenu({
  requestId,
  options,
  disabled,
  onSelect,
}: {
  readonly requestId: string
  readonly options: readonly ApprovalOption[]
  readonly disabled: boolean
  readonly onSelect: (option: ApprovalOption) => void
}): JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={disabled}
          aria-label={MORE_OPTIONS_LABEL}
        >
          <EllipsisIcon aria-hidden="true" />
          {MORE_LABEL}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {options.map((option) => {
          const item = (
            <DropdownMenuItem
              aria-describedby={
                option.warning === undefined ? undefined : warningId(requestId, option.decision)
              }
              onSelect={() => onSelect(option)}
            >
              {option.warning === undefined ? null : <TriangleAlertIcon aria-hidden="true" />}
              {optionLabel(option)}
            </DropdownMenuItem>
          )
          if (option.warning === undefined) return <div key={option.decision}>{item}</div>
          return (
            <div key={option.decision}>
              <Tooltip>
                <TooltipTrigger asChild>{item}</TooltipTrigger>
                <TooltipContent side="left">{option.warning}</TooltipContent>
              </Tooltip>
              <span
                id={warningId(requestId, option.decision)}
                className="sr-only touch:not-sr-only touch:block touch:px-2 touch:text-xs"
              >
                {option.warning}
              </span>
            </div>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Body({ item }: { readonly item: ApprovalRequestItem }): JSX.Element {
  const long = needsScrollHint(item.prompt)
  return (
    <div className="flex flex-col gap-2">
      <div
        className={cn("max-h-40 overflow-auto", long ? "focus-visible:ring-2" : null)}
        tabIndex={long ? 0 : undefined}
      >
        {item.requestKind === "command" ? (
          <pre className="whitespace-pre-wrap break-all rounded-md border border-white/[0.06] bg-black/20 p-2 font-mono text-xs select-text">
            {item.prompt}
          </pre>
        ) : (
          <MessageResponse className="text-sm select-text">{item.prompt}</MessageResponse>
        )}
      </div>
      {long ? <p className="text-xs text-(--ink-250)">{SCROLL_HINT}</p> : null}
      {item.reason === null ? null : (
        <p className="max-h-24 overflow-auto text-sm text-(--ink-200) select-text">{item.reason}</p>
      )}
    </div>
  )
}

function WhyPopover({
  override,
}: {
  readonly override: NonNullable<ApprovalRequestItem["fullAccessOverride"]>
}): JSX.Element {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="link" size="xs" className="h-auto self-start px-0">
          {FULL_ACCESS_LINK}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="text-sm">{FULL_ACCESS_EXPLANATIONS[override]}</PopoverContent>
    </Popover>
  )
}

function ResolvedLine({
  text,
  at,
}: {
  readonly text: string
  readonly at: number | null
}): JSX.Element {
  return (
    <div
      data-slot-name="approval-resolved"
      className="flex items-center gap-2 text-sm text-(--ink-250)"
    >
      <ShieldIcon aria-hidden="true" className="size-4 flex-none" />
      <span>{text}</span>
      {at === null ? null : <span>{formatOutcomeTime(at)}</span>}
    </div>
  )
}

export function ApprovalCardView({
  item,
  state,
  expired = false,
  onSelect,
}: {
  readonly item: ApprovalRequestItem
  readonly state: ApprovalViewState
  readonly expired?: boolean
  readonly onSelect: (option: ApprovalOption) => void
}): JSX.Element {
  if (state.phase === "resolved") {
    const outcome = outcomeLabel(state.response, false)
    return <ResolvedLine text={outcome ?? approvalTitle(item.requestKind)} at={state.resolvedAt} />
  }
  if (expired && state.phase === "idle") {
    return <ResolvedLine text={outcomeLabel(null, true) ?? ""} at={null} />
  }
  const title = approvalTitle(item.requestKind)
  const split = splitOptions(item.options)
  const interactive = state.phase !== "not_live"
  return (
    <TooltipProvider>
      <section
        aria-label={title}
        data-slot-name="approval"
        data-phase={state.phase}
        className="flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-surface-card p-4"
      >
        <header className="flex items-center gap-2">
          <span className="text-sm font-semibold text-foreground">{title}</span>
          <span className="rounded-full bg-white/[0.06] px-2 py-1 text-xs text-(--ink-200)">
            {approvalLabel(item.requestKind)}
          </span>
        </header>
        <Body item={item} />
        {item.fullAccessOverride === undefined || !interactive ? null : (
          <WhyPopover override={item.fullAccessOverride} />
        )}
        {interactive ? (
          <>
            <div className="flex items-center gap-2 text-sm text-(--ink-250)">
              <ShieldIcon aria-hidden="true" className="size-4 flex-none" />
              <span>{APPROVAL_PENDING_LABEL}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {split.decline === null ? null : (
                <OptionButton
                  requestId={item.requestId}
                  option={split.decline}
                  variant="secondary"
                  disabled={state.isResponding}
                  onSelect={onSelect}
                />
              )}
              {split.accept === null ? null : (
                <OptionButton
                  requestId={item.requestId}
                  option={split.accept}
                  variant="default"
                  disabled={state.isResponding}
                  onSelect={onSelect}
                />
              )}
              {split.more.length === 0 ? null : (
                <MoreMenu
                  requestId={item.requestId}
                  options={split.more}
                  disabled={state.isResponding}
                  onSelect={onSelect}
                />
              )}
            </div>
            {state.error === null ? null : (
              <p role="alert" className="text-sm text-danger">
                {state.error}
              </p>
            )}
          </>
        ) : (
          <p role="status" className="text-xs text-(--ink-250)">
            {state.error}
          </p>
        )}
      </section>
    </TooltipProvider>
  )
}

export function ApprovalCard({
  item,
  respond,
  expired = false,
}: {
  readonly item: ApprovalRequestItem
  readonly respond: RespondToRequest
  readonly expired?: boolean
}): JSX.Element {
  const responder = useRequestResponder({
    requestId: item.requestId,
    respond,
    live: item.live,
  })
  const { submit, ...state } = responder
  return (
    <ApprovalCardView
      item={item}
      state={state}
      expired={expired}
      onSelect={(option) => {
        void selectOption(submit, option)
      }}
    />
  )
}
