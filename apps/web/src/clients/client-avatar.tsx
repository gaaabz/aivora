import type { Client } from "@aivora/contracts"
import type { JSX } from "react"

import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { cn } from "@/lib/utils"

import { clientTint } from "./clients-store"

export interface ClientAvatarProps {
  readonly client: Pick<Client, "initials" | "color">
  readonly className?: string
}

export function ClientAvatar({ client, className }: ClientAvatarProps): JSX.Element {
  return (
    <Avatar aria-hidden="true" className={cn("size-6 rounded-sm", className)}>
      <AvatarFallback
        className="rounded-sm text-xs font-semibold"
        style={{ backgroundColor: clientTint(client.color), color: client.color }}
      >
        {client.initials}
      </AvatarFallback>
    </Avatar>
  )
}
