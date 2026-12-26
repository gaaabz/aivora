export function levelsReport(
  seconds: number,
  sounding: readonly (readonly [from: number, to: number, level?: number])[],
  noise = -55,
): string {
  return Array.from({ length: Math.round(seconds * 50) }, (_, at) => {
    const part = sounding.find(([from, to]) => at >= from * 50 && at < to * 50)
    const level = part === undefined ? noise + (at % 3) : (part[2] ?? -20) - (at % 5)
    return `frame:${at} pts:${at * 960} pts_time:${at / 50}\nlavfi.astats.Overall.RMS_level=${level}`
  }).join("\n")
}
