import { redactSecrets } from "../providers/claude/claude-events.ts"

const KEYS =
  /\b(?:sk-|gh[pousr]_|github_pat_|xox[abprs]-|AIza|AKIA|EAA|glpat-|hf_|npm_)[A-Za-z0-9_-]{12,}/g
const PRIVATE_KEYS = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*-----|$)/g
const NAMED =
  /\b(contraseñas?|claves?|password|passwd|pin)(\s*(?:[:=]|\bes\b|\bis\b)\s*)(?=\S*\d)\S{4,}/giu

export function redactMemory(text: string): string {
  return redactSecrets(text)
    .replace(PRIVATE_KEYS, "[redacted]")
    .replace(KEYS, "[redacted]")
    .replace(NAMED, "$1$2[redacted]")
}
