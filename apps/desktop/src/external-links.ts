export function externalUrl(raw: string): string | undefined {
  if (!URL.canParse(raw)) return undefined
  const url = new URL(raw)
  return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined
}
