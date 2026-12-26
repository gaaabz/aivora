import type { MemoryStatus } from "@aivora/contracts"

import { megabytes } from "@/media/installation"

export const ENGRAM_SEARCH = "Buscando si ya tienes Engram en este equipo…"

export function engramPlan({ engram, downloadBytes }: MemoryStatus): readonly string[] {
  const name = engram?.version === undefined ? "Engram" : `Engram ${engram.version}`
  if (engram?.usable === true) {
    return [
      `La memoria funciona con Engram, un programa gratuito. Ya tienes ${name}: Aivora usará ese y no descarga nada.`,
      "Aivora hace una copia del programa en su propia carpeta. Así, si actualizas o quitas el tuyo, la memoria sigue funcionando.",
      "La memoria de Aivora va aparte: no lee ni cambia la de tu Engram.",
    ]
  }
  return [
    "La memoria funciona con Engram, un programa gratuito.",
    ...(engram === undefined
      ? []
      : [`Ya tienes ${name}, pero Aivora no puede usarlo. El tuyo se queda como está.`]),
    `Se descargan ${megabytes(downloadBytes)} desde la página oficial de Engram en GitHub y se guardan en la carpeta de Aivora.`,
    engram === undefined
      ? "Si más adelante usas Engram por tu cuenta, su memoria irá aparte de la de Aivora."
      : "La memoria de Aivora va aparte: no lee ni cambia la de tu Engram.",
  ]
}

export function engramAction({ engram, downloadBytes }: MemoryStatus): string {
  return engram?.usable === true
    ? "Usar mi Engram"
    : `Descargar Engram (${megabytes(downloadBytes)})`
}
