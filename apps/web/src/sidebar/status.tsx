import {
  CircleCheck,
  Clock,
  LoaderCircle,
  type LucideIcon,
  MessageCircleQuestion,
} from "lucide-react"
import type { JSX } from "react"

import { cn } from "@/lib/utils"

import type { ConversationStatus } from "./conversation"

interface StatusStyle {
  readonly label: string
  readonly icon: LucideIcon
  readonly iconClass: string
  readonly textClass: string
}

export const STATUS: Record<ConversationStatus, StatusStyle> = {
  working: {
    label: "Trabajando",
    icon: LoaderCircle,
    iconClass: "animate-aiv-spin text-[#60A5FA]",
    textClass: "text-[#93C5FD]",
  },
  waiting: {
    label: "En espera",
    icon: Clock,
    iconClass: "text-[#FBBF24]",
    textClass: "text-(--ink-200)",
  },
  input: {
    label: "Te pregunta",
    icon: MessageCircleQuestion,
    iconClass: "text-brand",
    textClass: "text-[#F59E6B]",
  },
  done: {
    label: "Listo",
    icon: CircleCheck,
    iconClass: "text-[#4ADE80]",
    textClass: "text-(--ink-250)",
  },
}

export function StatusIcon({ status }: { readonly status: ConversationStatus }): JSX.Element {
  const { icon: Icon, iconClass } = STATUS[status]
  return <Icon strokeWidth={2} aria-hidden="true" className={cn("size-4 shrink-0", iconClass)} />
}
