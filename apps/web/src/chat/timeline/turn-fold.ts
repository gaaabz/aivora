import { ASK_PERSON_TOOL, isTerminalItemStatus, type TurnItem } from "@aivora/contracts"

import type { ProviderRow } from "../model/rows"

type TurnEntry =
  | { readonly kind: "reply"; readonly id: string; readonly text: string }
  | { readonly kind: "steer" | "answer" | "ask" | "pause" | "reasoning" | "work" }

type Reply = Extract<TurnEntry, { kind: "reply" }>

const RICH_STRUCTURE = /(?:^#{1,6}\s+\S|^```|^\|.+\|\s*$)/m
const LIST_ITEM = /^\s*(?:[-*+]|\d+\.)\s+\S/gm
const NARRATION =
  /^(?:ahora |primero |now )?(?:(?:voy a|vamos a|déjame|let me|i(?:['’]ll| will)) (?!know\b|be |resum|explic|aclar|summar|explain|clarif)|(?:estoy|i(?:['’]m| am)(?: now| still)?) \S+(?:ndo|ing)\b)/i
const SUBSTANTIVE_LENGTH = 120
const ANSWER_LENGTH = 180
const SIGN_OFF_LENGTH = 260
const NARRATION_LENGTH = 320
const LONG_ANSWER_LENGTH = 400

export function asksPerson(item: TurnItem): boolean {
  return (
    item.type === "dynamic_tool" &&
    (item.name.endsWith(ASK_PERSON_TOOL) || item.name === "AskUserQuestion")
  )
}

export function isSteer(item: TurnItem): boolean {
  return (
    item.type === "user_message" &&
    (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
  )
}

function turnEntry(item: TurnItem): TurnEntry | null {
  switch (item.type) {
    case "assistant_message": {
      const text = item.text.trim()
      return text === "" ? null : { kind: "reply", id: item.id, text }
    }
    case "user_message":
      return isSteer(item) ? { kind: "steer" } : null
    case "user_input_request":
      return { kind: item.answers === undefined ? "pause" : "answer" }
    case "approval_request":
      return { kind: "pause" }
    case "reasoning":
      return { kind: "reasoning" }
    case "system_notice":
      return null
    default:
      return { kind: asksPerson(item) ? "ask" : "work" }
  }
}

function isNarration(text: string): boolean {
  return (
    text.length < NARRATION_LENGTH &&
    !text.includes("\n\n") &&
    !RICH_STRUCTURE.test(text) &&
    text.match(LIST_ITEM) === null &&
    NARRATION.test(text)
  )
}

function isSignOff(text: string): boolean {
  return (
    text.length <= SIGN_OFF_LENGTH &&
    !RICH_STRUCTURE.test(text) &&
    (text.match(LIST_ITEM)?.length ?? 0) < 2
  )
}

function replyBefore(
  entries: readonly TurnEntry[],
  index: number,
  skips: (entry: TurnEntry) => boolean,
): Reply | null {
  const entry = entries
    .slice(0, index)
    .findLast((candidate) => candidate.kind !== "reasoning" && !skips(candidate))
  return entry?.kind === "reply" ? entry : null
}

function keptReplies(items: readonly TurnItem[]): ReadonlySet<string> {
  const entries = items.map(turnEntry).filter((entry) => entry !== null)
  const kept = new Set<string>()
  for (const [index, { kind }] of entries.entries()) {
    if (kind === "answer") {
      const reply = replyBefore(entries, index, (entry) => entry.kind === "ask")
      if (reply !== null) kept.add(reply.id)
    }
    if (kind === "steer") {
      let paused = false
      const reply = replyBefore(entries, index, (entry) => {
        const pause = entry.kind === "ask" || entry.kind === "pause" || entry.kind === "answer"
        paused ||= pause
        return pause
      })
      if (reply === null) continue
      if (paused || (reply.text.length >= SUBSTANTIVE_LENGTH && !isNarration(reply.text))) {
        kept.add(reply.id)
      }
    }
  }
  const last = entries.findLastIndex(({ kind }) => kind === "reply")
  const final = entries[last]
  if (final?.kind !== "reply" || !isSignOff(final.text)) return kept
  let steps = 0
  const answer = replyBefore(entries, last, (entry) => {
    if (entry.kind === "reply") return entry.text.length < ANSWER_LENGTH
    if (entry.kind !== "work" && entry.kind !== "ask") return false
    steps += 1
    return steps === 1
  })
  if (
    answer !== null &&
    (steps === 0 || answer.text.length >= LONG_ANSWER_LENGTH) &&
    answer.text.length >= final.text.length * 1.5 &&
    !isNarration(answer.text)
  ) {
    kept.add(answer.id)
  }
  return kept
}

export function foldedRowIds(
  rows: readonly ProviderRow[],
  items: readonly TurnItem[],
): readonly string[] {
  const answer = rows.findLastIndex(({ kind }) => kind === "provider-assistant")
  const compaction = rows.findLast(({ kind }) => kind === "provider-compaction")
  const kept = keptReplies(items)
  const folded = rows.filter((row, index) => {
    const beforeAnswer = answer === -1 || index < answer
    switch (row.kind) {
      case "provider-assistant":
        return beforeAnswer && !kept.has(row.id)
      case "provider-thinking":
      case "provider-todo":
        return true
      case "provider-work-group":
        return beforeAnswer || (!row.active && row.failures === 0)
      case "provider-compaction":
        return row !== compaction
      case "provider-request":
        return row.request === "approval" && beforeAnswer && isTerminalItemStatus(row.status)
      default:
        return false
    }
  })
  return folded.some(({ kind }) => kind !== "provider-compaction") ? folded.map(({ id }) => id) : []
}
