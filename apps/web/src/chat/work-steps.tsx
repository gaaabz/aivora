import {
  BanIcon,
  BrainIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleIcon,
  ListChecksIcon,
  LoaderCircleIcon,
  type LucideIcon,
  TerminalIcon,
  WrenchIcon,
  XIcon,
  ZapIcon,
} from "lucide-react"
import type { JSX } from "react"

import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning"
import { Task, TaskContent, TaskTrigger } from "@/components/ai-elements/task"
import { Tool, ToolContent } from "@/components/ai-elements/tool"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"

import type { AgentChatMessage, WorkStep, WorkStepKind } from "./messages-model"
import type { WorkState } from "./model/rows"

const ICONS: Readonly<Record<Exclude<WorkStepKind, "para">, LucideIcon>> = {
  tool: WrenchIcon,
  zap: ZapIcon,
  thought: BrainIcon,
  cmd: TerminalIcon,
  plan: ListChecksIcon,
}

const STATUS: Readonly<Record<WorkState, { label: string; Icon: LucideIcon; className: string }>> =
  {
    started: { label: "Pendiente", Icon: CircleIcon, className: "text-(--ink-250)" },
    updated: {
      label: "En curso",
      Icon: LoaderCircleIcon,
      className: "text-brand [&>svg]:animate-spin",
    },
    completed: { label: "Completado", Icon: CheckIcon, className: "text-success" },
    failed: { label: "Falló", Icon: XIcon, className: "text-danger" },
    cancelled: { label: "Cancelado", Icon: BanIcon, className: "text-(--ink-250)" },
  }

const rowClass = (step: WorkStep): string =>
  cn(
    "group -mx-1 flex min-h-8 w-[calc(100%+0.5rem)] items-center gap-3 rounded-md px-1 text-left text-sm text-(--ink-250)",
    step.strong && "text-(--ink-150)",
  )

const hoverClass = "cursor-pointer hover:bg-white/[0.03]"

function StepStatus({ state }: { readonly state: WorkState }): JSX.Element {
  const { label, Icon, className } = STATUS[state]
  return (
    <span
      data-slot-name="step-status"
      data-state={state}
      className={cn("flex flex-none items-center gap-1 text-sm", className)}
    >
      <Icon strokeWidth={1.7} aria-hidden="true" className="size-3" />
      {label}
    </span>
  )
}

function StepLine({
  step,
  chevron,
}: {
  readonly step: WorkStep
  readonly chevron: boolean
}): JSX.Element {
  const Icon = ICONS[step.kind as Exclude<WorkStepKind, "para">]
  return (
    <>
      <span className="flex w-4 flex-none justify-center text-(--ink-250)">
        <Icon strokeWidth={1.7} aria-hidden="true" className="size-4" />
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          step.kind === "cmd" ? "font-mono text-xs" : "text-sm",
        )}
      >
        {step.text}
      </span>
      {step.state !== null ? <StepStatus state={step.state} /> : null}
      {chevron ? (
        <ChevronRightIcon
          strokeWidth={2}
          aria-hidden="true"
          className="size-3 flex-none text-(--ink-250) transition-transform group-data-[state=open]:rotate-90"
        />
      ) : null}
    </>
  )
}

function DetailBody({ step }: { readonly step: WorkStep }): JSX.Element {
  return (
    <div className="flex flex-col gap-2 pt-1 pb-2 pl-7">
      {step.detail.map((paragraph) => (
        <p
          key={paragraph}
          className={cn(
            "m-0 whitespace-pre-wrap text-sm text-(--ink-200) text-pretty",
            step.kind === "cmd" && "font-mono text-xs",
          )}
        >
          {paragraph}
        </p>
      ))}
    </div>
  )
}

interface StepProps {
  readonly step: WorkStep
  readonly expanded: boolean
}

function ThoughtStep({ step, expanded }: StepProps): JSX.Element {
  return (
    <Reasoning
      className="mb-0"
      defaultOpen={expanded}
      isStreaming={step.state === "updated"}
      data-slot-name="work-step"
    >
      <ReasoningTrigger className={cn(rowClass(step), hoverClass, "w-[calc(100%+0.5rem)]")}>
        <StepLine step={step} chevron />
      </ReasoningTrigger>
      <ReasoningContent className="mt-0 pb-2 pl-7 text-sm text-(--ink-200)">
        {step.detail.join("\n\n")}
      </ReasoningContent>
    </Reasoning>
  )
}

function ToolStep({ step, expanded }: StepProps): JSX.Element {
  const hasDetail = step.detail.length > 0
  return (
    <Tool className="mb-0 rounded-none border-0" defaultOpen={expanded} data-slot-name="work-step">
      <CollapsibleTrigger
        disabled={!hasDetail}
        className={cn(rowClass(step), hasDetail ? hoverClass : "cursor-default")}
      >
        <StepLine step={step} chevron={hasDetail} />
      </CollapsibleTrigger>
      {hasDetail ? (
        <ToolContent>
          <DetailBody step={step} />
        </ToolContent>
      ) : null}
    </Tool>
  )
}

function LineStep({ step, expanded }: StepProps): JSX.Element {
  const hasDetail = step.detail.length > 0
  return (
    <Collapsible defaultOpen={expanded} data-slot-name="work-step">
      <CollapsibleTrigger
        disabled={!hasDetail}
        className={cn(rowClass(step), hasDetail ? hoverClass : "cursor-default")}
      >
        <StepLine step={step} chevron={hasDetail || step.kind === "cmd"} />
      </CollapsibleTrigger>
      {hasDetail ? (
        <CollapsibleContent>
          <DetailBody step={step} />
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  )
}

function Step({ step, expanded }: StepProps): JSX.Element {
  if (step.kind === "para") {
    return <p className="my-2 text-sm leading-relaxed text-(--ink-150) text-pretty">{step.text}</p>
  }
  if (step.kind === "thought" && step.detail.length > 0) {
    return <ThoughtStep step={step} expanded={expanded} />
  }
  if (step.kind === "tool") return <ToolStep step={step} expanded={expanded} />
  return <LineStep step={step} expanded={expanded} />
}

function keyedSteps(
  steps: readonly WorkStep[],
): readonly { readonly key: string; readonly step: WorkStep }[] {
  const seen = new Map<string, number>()
  return steps.map((step) => {
    const base = `${step.kind}:${step.text}`
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    return { key: `${base}:${count}`, step }
  })
}

export interface WorkStepsProps {
  readonly message: AgentChatMessage
  readonly expandDetails?: boolean
}

export function WorkSteps({ message, expandDetails = false }: WorkStepsProps): JSX.Element | null {
  if (message.work === null || message.steps.length === 0) return null
  return (
    <Task
      defaultOpen={message.workOpen || expandDetails}
      className="flex flex-col"
      data-slot-name="work-steps"
    >
      <TaskTrigger title={message.work}>
        <button
          type="button"
          className="group flex w-full cursor-pointer items-center gap-2 min-h-8 border-b border-line-1 pb-2 text-sm text-(--ink-250) select-none hover:text-(--ink-150)"
        >
          <span>{message.work}</span>
          <ChevronRightIcon
            strokeWidth={2}
            aria-hidden="true"
            className="size-3 transition-transform group-data-[state=open]:rotate-90"
          />
        </button>
      </TaskTrigger>
      <TaskContent className="[&>div]:mt-0 [&>div]:space-y-0 [&>div]:border-l-0 [&>div]:pt-2 [&>div]:pl-0">
        {keyedSteps(message.steps).map(({ key, step }) => (
          <Step key={key} step={step} expanded={expandDetails} />
        ))}
      </TaskContent>
    </Task>
  )
}
