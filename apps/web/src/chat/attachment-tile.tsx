import type { UserMessageAttachment } from "@aivora/contracts"
import { ImageIcon, PaperclipIcon, XIcon } from "lucide-react"
import { createContext, type JSX, useContext, useEffect, useState } from "react"

import { MessageAttachments } from "@/components/ai-elements/message"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { readChatImage } from "@/media/library-api"

export const AttachmentThread = createContext<string | undefined>(undefined)

export interface AttachmentTileProps {
  readonly name: string
  readonly mimeType?: string
}

export function AttachmentTile({ name, mimeType = "image/" }: AttachmentTileProps): JSX.Element {
  const Icon = mimeType.startsWith("image/") ? ImageIcon : PaperclipIcon
  return (
    <div
      title={name}
      data-slot-name="attachment"
      className="flex h-20 w-28 flex-col items-center justify-center gap-2 rounded-lg border border-line-2 bg-[repeating-linear-gradient(135deg,var(--ink-600)_0_6px,var(--ink-550)_6px_12px)] px-2 text-(--ink-200)"
    >
      <Icon strokeWidth={1.7} aria-hidden="true" className="size-4" />
      <span className="max-w-full truncate font-mono text-xs">{name}</span>
    </div>
  )
}

type ChatImage = "loading" | "missing" | { readonly src: string }

function useChatImage({ id, mimeType }: UserMessageAttachment): ChatImage {
  const threadId = useContext(AttachmentThread)
  const [image, setImage] = useState<ChatImage>("loading")
  useEffect(() => {
    if (threadId === undefined || id === undefined) {
      setImage("missing")
      return
    }
    let current = true
    let src: string | undefined
    setImage("loading")
    readChatImage(threadId, id, mimeType).then(
      (blob) => {
        if (!current) return
        src = URL.createObjectURL(blob)
        setImage({ src })
      },
      () => {
        if (current) setImage("missing")
      },
    )
    return () => {
      current = false
      if (src !== undefined) URL.revokeObjectURL(src)
    }
  }, [threadId, id, mimeType])
  return id === undefined ? "missing" : image
}

export function AttachmentThumb({
  attachment,
}: {
  readonly attachment: UserMessageAttachment
}): JSX.Element {
  const image = useChatImage(attachment)
  const { name, mimeType } = attachment
  if (typeof image === "object") {
    return (
      <img
        src={image.src}
        alt={name}
        title={name}
        className="size-6 flex-none rounded object-cover"
      />
    )
  }
  const Icon = mimeType.startsWith("image/") ? ImageIcon : PaperclipIcon
  return (
    <span
      title={name}
      className="flex size-6 flex-none items-center justify-center text-(--ink-250)"
    >
      <Icon strokeWidth={1.7} role="img" aria-label={name} className="size-4" />
    </span>
  )
}

function SentImage({
  attachment,
  lone,
}: {
  readonly attachment: UserMessageAttachment
  readonly lone: boolean
}): JSX.Element {
  const image = useChatImage(attachment)
  const { name, mimeType } = attachment
  if (image === "missing") return <AttachmentTile name={name} mimeType={mimeType} />
  const frame = cn(
    "relative overflow-hidden rounded-2xl bg-surface-control after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-white/12 after:ring-inset",
    lone ? "max-w-full" : "aspect-[4/3]",
  )
  if (image === "loading") {
    return (
      <div
        role="status"
        className={cn(
          "flex items-center justify-center px-2 text-center text-xs text-(--ink-250)",
          frame,
          lone && "h-48 w-64",
        )}
      >
        <span className="truncate">{name}</span>
      </div>
    )
  }
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          data-slot-name="attachment-image"
          aria-label={`Ampliar ${name}`}
          title={name}
          className={cn(
            "block cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-ring",
            frame,
          )}
        >
          <img
            src={image.src}
            alt={name}
            className={
              lone
                ? "block h-auto max-h-48 min-h-6 w-auto min-w-6 max-w-full object-contain"
                : "block size-full object-cover"
            }
          />
        </button>
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[92vh] w-[min(1200px,calc(100vw-2rem))] max-w-none flex-col gap-4 rounded-2xl border-line-2 bg-surface-block p-4 sm:max-w-none"
      >
        <div className="flex flex-none items-center gap-3">
          <DialogTitle className="min-w-0 flex-1 truncate text-sm font-medium">{name}</DialogTitle>
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Cerrar">
              <XIcon aria-hidden="true" />
            </Button>
          </DialogClose>
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <img src={image.src} alt={name} className="max-h-full max-w-full object-contain" />
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function SentAttachments({
  attachments,
}: {
  readonly attachments: readonly UserMessageAttachment[]
}): JSX.Element {
  const keyed = attachments.map((attachment, index) => ({
    key: `${String(index)}:${attachment.name}`,
    attachment,
  }))
  const images = keyed.filter(({ attachment }) => attachment.id !== undefined)
  const files = keyed.filter(({ attachment }) => attachment.id === undefined)
  return (
    <MessageAttachments aria-label="Adjuntos" className="max-w-[78%] flex-col items-end gap-2">
      {images.length === 0 ? null : (
        <div className={cn("max-w-full", images.length > 1 && "grid w-80 grid-cols-2 gap-2")}>
          {images.map(({ key, attachment }) => (
            <SentImage key={key} attachment={attachment} lone={images.length === 1} />
          ))}
        </div>
      )}
      {files.length === 0 ? null : (
        <div className="flex flex-wrap justify-end gap-2">
          {files.map(({ key, attachment: { name, mimeType } }) => (
            <AttachmentTile key={key} name={name} mimeType={mimeType} />
          ))}
        </div>
      )}
    </MessageAttachments>
  )
}
