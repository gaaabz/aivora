import type { VaultPurpose } from "@aivora/contracts"

interface KeyFormat {
  readonly label: string
  readonly purpose: VaultPurpose | null
  readonly pattern: RegExp
}

export interface PastedKey {
  readonly label: string
  readonly purpose: VaultPurpose | null
  readonly value: string
}

function token(body: string): RegExp {
  return new RegExp(`(?<![A-Za-z0-9_-])${body}(?![A-Za-z0-9_-])`, "g")
}

const KEY_FORMATS: readonly KeyFormat[] = [
  { label: "Google", purpose: "media.google", pattern: token("AIza[A-Za-z0-9_-]{35}") },
  { label: "Anthropic", purpose: null, pattern: token("sk-ant-[A-Za-z0-9_-]{20,}") },
  {
    label: "OpenAI",
    purpose: "other",
    pattern: token(
      "(?:sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20})",
    ),
  },
  {
    label: "GitHub",
    purpose: "other",
    pattern: token("(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59})"),
  },
  { label: "Slack", purpose: "other", pattern: token("xox[abprs]-[A-Za-z0-9-]{20,}") },
  { label: "Stripe", purpose: "other", pattern: token("[sr]k_live_[A-Za-z0-9]{20,}") },
  {
    label: "Clave privada",
    purpose: "other",
    pattern:
      /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]+?-----END (?:[A-Z]+ )*PRIVATE KEY-----/g,
  },
]

export function findPastedKeys(text: string): readonly PastedKey[] {
  const keys = new Map<string, PastedKey>()
  for (const { label, purpose, pattern } of KEY_FORMATS) {
    for (const [value] of text.matchAll(pattern)) keys.set(value, { label, purpose, value })
  }
  return [...keys.values()]
}

export function withoutKey(text: string, value: string): string {
  return text.replaceAll(` ${value}`, "").replaceAll(value, "").trim()
}
