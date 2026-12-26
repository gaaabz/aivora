import type { PieceNetwork } from "@aivora/contracts"
import type { LucideIcon } from "lucide-react"
import { Music2Icon } from "lucide-react"
import type { JSX } from "react"

import facebook from "@/assets/networks/facebook-logo-secondary.png"
import instagram from "@/assets/networks/instagram-glyph-white.svg"
import linkedin from "@/assets/networks/linkedin-inbug-white.png"

export const NETWORK_NAMES: Readonly<Record<PieceNetwork, string>> = {
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  linkedin: "LinkedIn",
}

type Mark = { readonly src: string } | { readonly Icon: LucideIcon }

const NETWORK_TILES: Readonly<Record<PieceNetwork, { readonly background: string } & Mark>> = {
  instagram: {
    background: "linear-gradient(45deg,#F58529,#DD2A7B 55%,#8134AF)",
    src: instagram,
  },
  facebook: { background: "#1877F2", src: facebook },
  tiktok: { background: "#18181B", Icon: Music2Icon },
  linkedin: { background: "#0A66C2", src: linkedin },
}

export function NetworkTile({
  network,
  size,
  glyph,
  radius,
  label,
}: {
  readonly network: PieceNetwork
  readonly size: number
  readonly glyph: number
  readonly radius: number
  readonly label?: string
}): JSX.Element {
  const tile = NETWORK_TILES[network]
  return (
    <span
      role="img"
      aria-label={label}
      aria-hidden={label === undefined}
      className="flex flex-none items-center justify-center text-white"
      style={{ width: size, height: size, borderRadius: radius, background: tile.background }}
    >
      {"src" in tile ? (
        <img
          src={tile.src}
          alt=""
          aria-hidden="true"
          width={glyph}
          height={glyph}
          style={{ objectFit: "contain" }}
        />
      ) : (
        <tile.Icon aria-hidden="true" strokeWidth={2} style={{ width: glyph, height: glyph }} />
      )}
    </span>
  )
}
