import { type BrandSheet, PROPOSE_BRAND_TOOL, type TurnItem } from "@aivora/contracts"
import { PaletteIcon } from "lucide-react"
import { type JSX, useEffect } from "react"
import { BrandDialog } from "@/clients/brand/brand-dialog"
import { contentOf, proposalSummary } from "@/clients/brand/brand-model"
import {
  changeBrand,
  loadBrand,
  openBrand,
  takeFiles,
  useBrand,
  useBrands,
} from "@/clients/brand/brand-store"
import { usePromptInputAttachments } from "@/components/ai-elements/prompt-input"
import { Button } from "@/components/ui/button"
import { useActiveConversation } from "@/layout/conversation-context"
import { useActiveView } from "@/layout/view-context"

import { LoteBlockHeader } from "./lote-block-header"
import type { ProviderBrandRow, ProviderRow } from "./model/rows"
import { focusComposer, NEW_THREAD_KEY, useNewChat } from "./new-chat-context"

export function withBrandRow(
  rows: readonly ProviderRow[],
  items: readonly TurnItem[],
  clientId: string | undefined,
): readonly ProviderRow[] {
  const call = items.findLast(
    (item) =>
      item.type === "dynamic_tool" &&
      item.name.endsWith(PROPOSE_BRAND_TOOL) &&
      item.status === "completed",
  )
  const at = rows.findIndex(
    (row) =>
      row.kind === "provider-work-group" && row.entries.some((entry) => entry.id === call?.id),
  )
  if (call === undefined || clientId === undefined || at === -1) return rows
  const card: ProviderBrandRow = { kind: "provider-brand", id: `brand:${call.id}`, clientId }
  return [...rows.slice(0, at + 1), card, ...rows.slice(at + 1)]
}

export interface LiveBrandCardViewProps {
  readonly sheet: BrandSheet
  readonly busy: boolean
  readonly message?: string | undefined
  readonly onAccept: () => void
  readonly onOpen: () => void
}

export function LiveBrandCardView({
  sheet,
  busy,
  message,
  onAccept,
  onOpen,
}: LiveBrandCardViewProps): JSX.Element {
  const { confirmed, proposed } = contentOf(sheet)
  const waiting = proposed.length > 0
  const colors = (waiting ? proposed : confirmed).flatMap(({ value }) =>
    value.kind === "color" ? [value.hex] : [],
  )
  return (
    <section
      aria-label="Marca del cliente"
      data-slot-name="live-brand"
      className="overflow-hidden rounded-xl border border-line-1"
    >
      <LoteBlockHeader
        icon={PaletteIcon}
        title={
          !waiting
            ? "Marca al día"
            : confirmed.length === 0
              ? "Así entendí la marca. ¿Es así?"
              : "Cambios para la marca"
        }
        action={
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onOpen}>
              {waiting ? "Revisar" : "Ver marca"}
            </Button>
            {waiting ? (
              <Button type="button" size="sm" disabled={busy} onClick={onAccept}>
                Así es
              </Button>
            ) : null}
          </div>
        }
      >
        {waiting
          ? proposalSummary(proposed, confirmed.length > 0)
          : proposalSummary(confirmed, false)}
      </LoteBlockHeader>
      {colors.length === 0 ? null : (
        <div aria-hidden="true" className="flex h-8">
          {[...new Set(colors)].map((hex) => (
            <span key={hex} className="flex-1" style={{ background: hex }} />
          ))}
        </div>
      )}
      {message === undefined ? null : (
        <p role="alert" className="m-0 px-4 py-3 text-sm text-danger">
          {message}
        </p>
      )}
    </section>
  )
}

export function LiveBrandCard({ row }: { readonly row: ProviderBrandRow }): JSX.Element | null {
  const { id, clientId } = row
  const { sheet, busy, message } = useBrand(clientId)
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new proposal has its own id
  useEffect(() => {
    void loadBrand(clientId)
  }, [id, clientId])
  if (sheet === undefined) return null
  return (
    <LiveBrandCardView
      sheet={sheet}
      busy={busy}
      message={message}
      onOpen={() => openBrand(clientId)}
      onAccept={() =>
        void changeBrand(clientId, { kind: "accept", ids: sheet.proposals.map((one) => one.id) })
      }
    />
  )
}

export function BrandFiles(): null {
  const { files } = useBrands()
  const { activeConversationId } = useActiveConversation()
  const { add } = usePromptInputAttachments()
  const ready = activeConversationId === null && files.length > 0
  useEffect(() => {
    if (!ready) return
    const taken = takeFiles()
    if (taken.length > 0) add(taken)
  }, [ready, add])
  return null
}

export function LiveBrandDialog(): JSX.Element {
  const { draftOf, setDraft, pickClient } = useNewChat()
  const { setActiveConversationId } = useActiveConversation()
  const { setView } = useActiveView()
  return (
    <BrandDialog
      onChat={(clientId, text) => {
        const draft = draftOf(NEW_THREAD_KEY).trimEnd()
        pickClient(clientId)
        setDraft(NEW_THREAD_KEY, draft === "" ? text : `${draft}\n\n${text}`)
        setActiveConversationId(null)
        setView("chat")
        requestAnimationFrame(focusComposer)
      }}
    />
  )
}
