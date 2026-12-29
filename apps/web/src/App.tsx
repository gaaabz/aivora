import type { JSX } from "react"

import { LoteProvider } from "@/chat/lote-context"
import { ClientsProvider } from "@/clients/clients-context"
import { AppLayout } from "@/layout/app-layout"
import { ViewProvider } from "@/layout/view-context"
import { PieceDraftsProvider } from "@/lotes/drafts-context"
import { LotesProvider } from "@/lotes/lotes-context"
import { MemoryWelcome } from "@/memory/memory-welcome"
import { PublicationsProvider } from "@/publications/publications-context"
import { isRemote } from "@/remote/only-on-computer"
import { TasksProvider } from "@/tasks/tasks-context"

export function App(): JSX.Element {
  return (
    <ViewProvider>
      <LoteProvider>
        <ClientsProvider>
          <LotesProvider>
            <PieceDraftsProvider>
              <TasksProvider>
                <PublicationsProvider>
                  <AppLayout />
                  {isRemote() ? null : <MemoryWelcome />}
                </PublicationsProvider>
              </TasksProvider>
            </PieceDraftsProvider>
          </LotesProvider>
        </ClientsProvider>
      </LoteProvider>
    </ViewProvider>
  )
}
