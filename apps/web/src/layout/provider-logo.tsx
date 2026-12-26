import type { JSX } from "react"

import claude from "@/assets/providers/claude-spark-clay.svg"
import gemini from "@/assets/providers/gemini-color.svg"
import openai from "@/assets/providers/openai-blossom-white.svg"
import opencode from "@/assets/providers/opencode-logo-light.svg"

export type Provider = "claude" | "codex" | "gemini" | "opencode"

interface Treatment {
  readonly src: string
  readonly tint: string
  readonly scale?: number
}

const TREATMENTS: Record<Provider, Treatment> = {
  claude: { src: claude, tint: "transparent" },
  codex: { src: openai, tint: "var(--ink-500)", scale: 1.97 },
  gemini: { src: gemini, tint: "rgba(66,133,244,0.14)" },
  opencode: { src: opencode, tint: "var(--ink-50)" },
}

export function ProviderLogo({
  provider,
  size = 20,
  tile = true,
}: {
  readonly provider: Provider
  readonly size?: number
  readonly tile?: boolean
}): JSX.Element {
  const { src, tint, scale } = TREATMENTS[provider]
  const glyph = tile ? Math.round(size * 0.65) : size
  return (
    <span
      role="img"
      aria-label={provider}
      title={provider}
      style={{
        width: size,
        height: size,
        flex: "none",
        borderRadius: Math.round(size * 0.27),
        background: tile ? tint : "transparent",
        color: tile ? "var(--ink-950)" : "var(--ink-50)",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <img
        src={src}
        alt=""
        aria-hidden="true"
        width={glyph}
        height={glyph}
        style={scale === undefined ? undefined : { transform: `scale(${scale})` }}
      />
    </span>
  )
}
