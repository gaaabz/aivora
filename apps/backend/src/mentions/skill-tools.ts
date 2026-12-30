import hyperframes from "../../../../third_party/hyperframes-skills/manifest.json" with {
  type: "json",
}
import social from "../../../../third_party/social-media-skills/manifest.json" with { type: "json" }
import storytelling from "../../../../third_party/storytelling-skills/manifest.json" with {
  type: "json",
}

export interface SkillCall {
  readonly tool: string
  readonly input?: Readonly<Record<string, unknown>>
  readonly documents?: readonly string[]
}

const OWN: Readonly<Record<string, SkillCall>> = {
  "aivora.skill.brand-sheet": { tool: "read_brand", input: { guide: true } },
  "aivora.skill.photo-studio": { tool: "read_photo_skill" },
  "aivora.skill.social-design": { tool: "read_design_skill" },
  "aivora.skill.video": { tool: "read_video_skill" },
}

const REVIEWED = (
  [
    [hyperframes, "read_video_skill"],
    [social, "read_post_skill"],
    [storytelling, "read_post_skill"],
  ] as const
).flatMap(([{ source, skills }, tool]) =>
  skills.flatMap(({ path, files }: { path: string; files: readonly { id?: string }[] }) => {
    const documents = files.flatMap(({ id }) => id ?? [])
    const call: SkillCall = { tool, documents }
    return documents.length === 0 ? [] : [[`${source.repository}/${path}`, call] as const]
  }),
)

const CALLS: ReadonlyMap<string, SkillCall> = new Map([...Object.entries(OWN), ...REVIEWED])

export function skillCall(id: string): SkillCall | undefined {
  return CALLS.get(id)
}
