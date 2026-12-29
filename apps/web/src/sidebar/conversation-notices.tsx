import type { SessionThreadSummary } from "@aivora/contracts"
import { CircleAlert, CircleCheck, type LucideIcon, MessageCircleQuestion, X } from "lucide-react"
import { type JSX, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { useActiveConversation } from "@/layout/conversation-context"
import { useActiveView } from "@/layout/view-context"
import { cn } from "@/lib/utils"
import { preferences } from "@/settings/preferences"

import {
  channelsFor,
  NOTICE_TITLES,
  type Notice,
  type NoticeKind,
  noticesOf,
  type SeenStatuses,
  statusesOf,
} from "./conversation-notices-model"

const TOAST_MS = 8000

const TONES: Readonly<Record<NoticeKind, readonly number[]>> = {
  done: [660, 880],
  failed: [440, 330],
  input: [740, 740],
}

const ICONS: Readonly<Record<NoticeKind, { readonly icon: LucideIcon; readonly color: string }>> = {
  done: { icon: CircleCheck, color: "text-[#4ADE80]" },
  failed: { icon: CircleAlert, color: "text-danger" },
  input: { icon: MessageCircleQuestion, color: "text-brand" },
}

let audio: AudioContext | undefined

async function playTone(kind: NoticeKind): Promise<void> {
  try {
    audio ??= new AudioContext()
    await audio.resume()
    for (const [index, frequency] of TONES[kind].entries()) {
      const at = audio.currentTime + index * 0.16
      const gain = audio.createGain()
      gain.gain.setValueAtTime(0.0001, at)
      gain.gain.exponentialRampToValueAtTime(0.12, at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.3)
      gain.connect(audio.destination)
      const tone = audio.createOscillator()
      tone.frequency.value = frequency
      tone.connect(gain)
      tone.start(at)
      tone.stop(at + 0.32)
    }
  } catch {}
}

function revealWindow(): void {
  window.focus()
  const session = (window.aivora as { readonly session?: { reveal?: () => Promise<void> } })
    ?.session
  void session?.reveal?.().catch(() => undefined)
}

function NoticeToast({
  notice,
  onOpen,
  onClose,
}: {
  readonly notice: Notice
  readonly onOpen: (threadId: string) => void
  readonly onClose: (notice: Notice) => void
}): JSX.Element {
  const { icon: Icon, color } = ICONS[notice.kind]
  useEffect(() => {
    const timer = setTimeout(() => onClose(notice), TOAST_MS)
    return () => clearTimeout(timer)
  }, [notice, onClose])
  return (
    <div className="flex w-80 items-start gap-1 rounded-xl border border-line-3 bg-popover p-1 shadow-[0_24px_60px_rgba(0,0,0,0.55)]">
      <button
        type="button"
        onClick={() => onOpen(notice.threadId)}
        className="flex min-w-0 flex-1 items-start gap-3 rounded-lg p-2 text-left outline-none hover:bg-surface-card focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon strokeWidth={2} aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", color)} />
        <span className="flex min-w-0 flex-col gap-1">
          <span className="text-sm font-medium text-foreground">{NOTICE_TITLES[notice.kind]}</span>
          <span className="truncate text-xs text-(--ink-200)">{notice.title}</span>
        </span>
      </button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Cerrar aviso"
        onClick={() => onClose(notice)}
        className="text-(--ink-250)"
      >
        <X strokeWidth={2} aria-hidden="true" />
      </Button>
    </div>
  )
}

export function ConversationNotices({
  threads,
}: {
  readonly threads: readonly SessionThreadSummary[] | undefined
}): JSX.Element {
  const { activeConversationId, setActiveConversationId } = useActiveConversation()
  const { view, setView } = useActiveView()
  const [toasts, setToasts] = useState<readonly Notice[]>([])
  const seen = useRef<SeenStatuses | undefined>(undefined)
  const system = useRef(new Map<string, Notification>())
  const visibleId = view === "chat" ? activeConversationId : null
  const close = useRef((notice: Notice) =>
    setToasts((current) => current.filter((other) => other !== notice)),
  ).current

  const open = (threadId: string): void => {
    setActiveConversationId(threadId)
    setView("chat")
  }
  const latest = useRef({ open, visibleId })
  latest.current = { open, visibleId }

  useEffect(() => {
    if (visibleId === null) return
    setToasts((current) => current.filter(({ threadId }) => threadId !== visibleId))
    system.current.get(visibleId)?.close()
    system.current.delete(visibleId)
  }, [visibleId])

  useEffect(() => {
    if (threads === undefined) return
    const notices = seen.current === undefined ? [] : noticesOf(seen.current, threads)
    seen.current = statusesOf(threads)
    const focused = document.visibilityState === "visible" && document.hasFocus()
    const { notifications, inAppNotices } = preferences.get()
    for (const notice of notices) {
      const { threadId, kind, title } = notice
      const channels = channelsFor(
        { focused, onScreen: latest.current.visibleId === threadId },
        notifications,
        inAppNotices,
      )
      if (channels.sound) void playTone(kind)
      if (channels.inApp) {
        setToasts((current) => [
          ...current.filter((other) => other.threadId !== threadId).slice(-2),
          notice,
        ])
      }
      if (!channels.system || typeof Notification === "undefined") continue
      if (Notification.permission !== "granted") continue
      system.current.get(threadId)?.close()
      const shown = new Notification(NOTICE_TITLES[kind], {
        body: title,
        silent: true,
        requireInteraction: true,
      })
      system.current.set(threadId, shown)
      shown.addEventListener("click", () => {
        shown.close()
        revealWindow()
        latest.current.open(threadId)
      })
    }
  }, [threads])

  return (
    <div
      role="status"
      data-slot-name="conversation-notices"
      className="fixed right-4 bottom-4 z-50 flex flex-col gap-2 phone:top-[calc(env(safe-area-inset-top)+4rem)] phone:bottom-auto"
    >
      {toasts.map((notice) => (
        <NoticeToast key={notice.threadId} notice={notice} onOpen={open} onClose={close} />
      ))}
    </div>
  )
}
