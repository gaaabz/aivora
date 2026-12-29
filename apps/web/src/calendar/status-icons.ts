import type { PieceStatus } from "@aivora/contracts"
import {
  CalendarCheck,
  CircleAlert,
  CircleCheck,
  CircleQuestionMark,
  Clock,
  type LucideIcon,
  PenLine,
  ThumbsUp,
} from "lucide-react"

export const STATUS_ICONS: Readonly<Record<PieceStatus, LucideIcon>> = {
  draft: PenLine,
  approved: ThumbsUp,
  scheduled: Clock,
  scheduled_in_meta: CalendarCheck,
  published: CircleCheck,
  failed: CircleAlert,
  doubtful: CircleQuestionMark,
}
