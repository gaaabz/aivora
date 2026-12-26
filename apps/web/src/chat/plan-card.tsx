import type { TodoStep, TodoStepStatus } from "@aivora/contracts"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleIcon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  ListChecksIcon,
  LoaderCircleIcon,
  type LucideIcon,
} from "lucide-react"
import { type JSX, useEffect, useRef, useState } from "react"

import { MessageResponse } from "@/components/ai-elements/message"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

import {
  COPIED_LABEL,
  COPIED_RESET_MS,
  COPY_FAILED_MESSAGE,
  COPY_LABEL,
  copyPlan,
  downloadPlan,
  isPlanCollapsible,
  planPreview,
  planToggleLabel,
  todoStatusLabel,
} from "./plan-model"

export interface PlanCardProps {
  readonly markdown: string
  readonly streaming: boolean
}

export function PlanCard({ markdown, streaming }: PlanCardProps): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const collapsible = isPlanCollapsible(markdown)

  useEffect(() => () => clearTimeout(timer.current), [])

  const onCopy = (): void => {
    void copyPlan(markdown, navigator.clipboard).then((outcome) => {
      clearTimeout(timer.current)
      setCopied(outcome === "copied")
      setCopyFailed(outcome === "unavailable")
      timer.current = setTimeout(() => {
        setCopied(false)
        setCopyFailed(false)
      }, COPIED_RESET_MS)
    })
  }

  return (
    <section
      aria-label="Plan"
      data-streaming={streaming ? "true" : undefined}
      className="flex flex-col gap-2 rounded-xl border border-line-2 bg-card p-4 text-card-foreground"
    >
      <header className="flex items-center gap-2">
        <ListChecksIcon className="size-4 shrink-0" aria-hidden />
        <h3 className="m-0 text-sm font-medium">Plan</h3>
        {streaming ? (
          <LoaderCircleIcon className="size-4 animate-spin text-muted-foreground" aria-hidden />
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          {collapsible ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? <ChevronUpIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}
              {planToggleLabel(expanded)}
            </Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon" aria-label="Acciones del plan">
                <EllipsisIcon aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onCopy}>
                {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                {copied ? COPIED_LABEL : COPY_LABEL}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => downloadPlan(markdown)}>
                <DownloadIcon aria-hidden />
                Descargar como markdown
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      <div className="text-sm leading-relaxed">
        <MessageResponse>{planPreview(markdown, expanded)}</MessageResponse>
      </div>
      {copyFailed ? (
        <p role="status" className="text-sm text-destructive">
          {COPY_FAILED_MESSAGE}
        </p>
      ) : null}
    </section>
  )
}

const TODO_ICONS: Readonly<Record<TodoStepStatus, { Icon: LucideIcon; className: string }>> = {
  pending: { Icon: CircleIcon, className: "text-muted-foreground" },
  running: { Icon: LoaderCircleIcon, className: "text-brand animate-spin" },
  completed: { Icon: CheckIcon, className: "text-primary" },
}

export interface TodoListCardProps {
  readonly steps: readonly TodoStep[]
}

export function TodoListCard({ steps }: TodoListCardProps): JSX.Element {
  return (
    <ul className="flex flex-col gap-2 rounded-xl border border-line-2 bg-card p-4 text-sm text-card-foreground">
      {steps.map((step, index) => {
        const { Icon, className } = TODO_ICONS[step.status]
        return (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: steps have no stable id
            key={index}
            data-status={step.status}
            className="flex items-center gap-2"
          >
            <Icon className={cn("size-4 shrink-0", className)} aria-hidden />
            <span
              className={cn(step.status === "completed" && "text-muted-foreground line-through")}
            >
              {step.text}
            </span>
            <span className="ml-auto text-xs text-muted-foreground">
              {todoStatusLabel(step.status)}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
