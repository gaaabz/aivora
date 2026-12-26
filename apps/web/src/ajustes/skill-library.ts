export interface SkillText {
  readonly id: string
  readonly text: string
}

export interface SkillEntry {
  readonly id: string
  readonly name: string
  readonly purpose: string
  readonly author: string
  readonly license: string
  readonly version: string
  readonly reviewed?: string
  readonly source?: string
  readonly texts: readonly SkillText[]
}

export interface OwnSkill {
  readonly id: string
  readonly version: string
  readonly document: readonly string[]
}

export interface SkillManifest {
  readonly source: {
    readonly repository: string
    readonly version: string
    readonly commit: string
    readonly license: string
  }
  readonly approval: { readonly date: string }
  readonly skills: readonly {
    readonly path: string
    readonly why: string
    readonly files: readonly { readonly id: string }[]
  }[]
}

export interface SkillDocuments {
  readonly documents: readonly SkillText[]
}

const OWN_PREFIX = "aivora.skill."

const OWN: Readonly<Record<string, readonly [name: string, purpose: string]>> = {
  "brand-sheet": ["Hoja de marca", "Enseña al agente a reunir y ordenar la marca de un cliente."],
  "photo-studio": [
    "Fotos de anuncio",
    "Enseña al agente a convertir una foto normal en una foto de anuncio, sin cambiar el producto.",
  ],
  "social-design": [
    "Diseño para redes",
    "Enseña al agente a diseñar publicaciones que se entienden en un segundo.",
  ],
  video: ["Vídeo", "Enseña al agente a crear vídeos en Aivora."],
}

export function ownSkill({ id, version, document }: OwnSkill): SkillEntry {
  const slug = id.startsWith(OWN_PREFIX) ? id.slice(OWN_PREFIX.length) : id
  const [name, purpose] = OWN[slug] ?? [slug, document[0]?.replace(/^#+\s*/, "") ?? ""]
  return {
    id,
    name,
    purpose,
    author: "Aivora",
    license: "Propia de Aivora",
    version,
    texts: [{ id: slug, text: document.join("\n") }],
  }
}

export function reviewedSkills(
  { source, approval, skills }: SkillManifest,
  { documents }: SkillDocuments,
): readonly SkillEntry[] {
  return skills.flatMap(({ path, why, files }) => {
    const texts = files.flatMap(({ id }) => documents.find((document) => document.id === id) ?? [])
    if (texts.length === 0) return []
    return [
      {
        id: `${source.repository}/${path}`,
        name: path.split("/").at(-1) ?? path,
        purpose: why,
        author: source.repository.split("/")[0] ?? source.repository,
        license: source.license,
        version: source.version,
        reviewed: approval.date,
        source: `https://github.com/${source.repository}/tree/${source.commit}`,
        texts,
      },
    ]
  })
}

const OWN_FILES = import.meta.glob<OwnSkill>("../../../backend/src/skills/*/skill.json", {
  import: "default",
})
const MANIFESTS = import.meta.glob<SkillManifest>("../../../../third_party/*/manifest.json", {
  import: "default",
})
const LIBRARIES = import.meta.glob<SkillDocuments>("../../../../third_party/*/library.json", {
  import: "default",
})

export interface SkillLibrary {
  readonly own: readonly SkillEntry[]
  readonly reviewed: readonly SkillEntry[]
}

export async function loadSkillLibrary(): Promise<SkillLibrary> {
  const own = Promise.all(Object.values(OWN_FILES).map((load) => load()))
  const reviewed = Promise.all(
    Object.entries(MANIFESTS).map(async ([path, load]) => {
      const documents = LIBRARIES[path.replace(/manifest\.json$/, "library.json")]
      return documents === undefined ? [] : reviewedSkills(await load(), await documents())
    }),
  )
  return { own: (await own).map(ownSkill), reviewed: (await reviewed).flat() }
}
