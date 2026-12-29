import type { Client, MemoryEntriesOutcome, Routine } from "@aivora/contracts"
import { useEffect, useState } from "react"

import { loadBrand, useBrand } from "@/clients/brand/brand-store"
import { useClients } from "@/clients/clients-context"
import { askEntries } from "@/memory/client-memory"
import { readMemoryBridge } from "@/memory/memory-status"
import { askRoutines } from "@/routines/routines-model"

const ROUTINES_POLL_MS = 5000
const SETTLE_MS = 300

export interface ClientExtras {
  readonly routines: readonly Routine[]
  readonly proposals: number
  readonly lessons: number
}

export function pendingLessons(outcome: MemoryEntriesOutcome): number {
  return outcome.ok ? outcome.entries.filter(({ lesson }) => lesson?.state === "pending").length : 0
}

export function useClientExtras(clientId: Client["id"], changeKey: string): ClientExtras {
  const [routines, setRoutines] = useState<readonly Routine[]>([])
  const [lessons, setLessons] = useState(0)
  const { sheet } = useBrand(clientId)
  const { editing } = useClients()

  useEffect(() => {
    let current = true
    const ask = async (): Promise<void> => {
      const answer = await askRoutines()
      if (current && answer.ok) setRoutines(answer.routines)
    }
    void ask()
    const timer = setInterval(() => void ask(), ROUTINES_POLL_MS)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: each change of the chat can bring proposals and lessons
  useEffect(() => {
    if (editing) return
    let current = true
    const load = async (): Promise<void> => {
      void loadBrand(clientId)
      const outcome = await askEntries(
        readMemoryBridge((globalThis as { aivora?: unknown }).aivora),
        { clientId },
      )
      if (current) setLessons(pendingLessons(outcome))
    }
    const reload = (): void => void load()
    const timer = setTimeout(reload, SETTLE_MS)
    window.addEventListener("focus", reload)
    return () => {
      current = false
      clearTimeout(timer)
      window.removeEventListener("focus", reload)
    }
  }, [clientId, changeKey, editing])

  return { routines, proposals: sheet?.proposals.length ?? 0, lessons }
}
