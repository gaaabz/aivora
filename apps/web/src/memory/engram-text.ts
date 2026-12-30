import type { MemoryStatus } from "@aivora/contracts"

import { megabytes } from "@/media/installation"

export const ENGRAM_SEARCH = "Buscando si ya tienes Engram en este equipo…"

export function engramProblem({ engram }: MemoryStatus): string | undefined {
  if (engram === undefined || engram.usable) return undefined
  const { version, required } = engram
  const reason =
    version === undefined
      ? "Tienes Engram, pero no se pudo leer su versión."
      : required === undefined
        ? `Tu Engram ${version} no funcionó con Aivora.`
        : `Tienes Engram ${version} y Aivora necesita la ${required} o posterior.`
  return `${reason} Aivora instalará su propia copia; la tuya no cambia.`
}

export function engramPlan({ engram, downloadBytes }: MemoryStatus): readonly string[] {
  if (engram?.usable === true) {
    return [
      `La memoria funciona con Engram, un programa gratuito. Ya tienes Engram ${engram.version}: Aivora usará ese y no descarga nada.`,
      "Aivora hace una copia del programa en su propia carpeta. Así, si actualizas o quitas el tuyo, la memoria sigue funcionando.",
      "La memoria de Aivora va aparte: no lee ni cambia la de tu Engram.",
    ]
  }
  return [
    "La memoria funciona con Engram, un programa gratuito.",
    `Se descargan ${megabytes(downloadBytes)} desde la página oficial de Engram en GitHub y se guardan en la carpeta de Aivora.`,
    engram === undefined
      ? "Si más adelante usas Engram por tu cuenta, su memoria irá aparte de la de Aivora."
      : "La memoria de Aivora va aparte: no lee ni cambia la de tu Engram.",
  ]
}

export function engramSize({ engram, downloadBytes }: MemoryStatus): string {
  return engram?.usable === true ? "sin descarga" : megabytes(downloadBytes)
}
