import { ChevronDown } from "lucide-react"
import type { JSX } from "react"
import { useEffect, useState } from "react"

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"

import { loadSkillLibrary, type SkillEntry, type SkillLibrary } from "../skill-library"
import { SettingsCard, SettingsSection } from "./settings-section"

function SkillRow({ skill }: { readonly skill: SkillEntry }): JSX.Element {
  const { name, purpose, author, license, version, reviewed, source, texts } = skill
  return (
    <Collapsible className="border-t border-white/6 first:border-t-0">
      <CollapsibleTrigger className="group flex w-full items-center gap-4 px-4 py-3 text-left">
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="font-medium text-[#EDEDEF]">{name}</span>
          <span className="text-xs text-(--ink-250)">{purpose}</span>
          <span className="text-xs text-(--ink-250)">
            {`Autor: ${author} · Licencia: ${license} · Versión ${version}`}
            {reviewed === undefined ? null : ` · Revisada el ${reviewed}`}
          </span>
        </span>
        <span className="flex-none text-xs text-[#A1A1AA]">Leer</span>
        <ChevronDown
          strokeWidth={2}
          aria-hidden="true"
          className="size-4 flex-none text-(--ink-250) group-data-[state=open]:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-3 px-4 pb-4">
        {source === undefined ? null : (
          <a
            href={source}
            target="_blank"
            rel="noreferrer"
            className="self-start text-xs text-[#F2703A] underline underline-offset-2"
          >
            Ver el original
          </a>
        )}
        {texts.map(({ id, text }) => (
          <section key={id} aria-label={id} className="flex flex-col gap-2">
            {texts.length === 1 ? null : (
              <h4 className="m-0 font-mono text-xs text-[#A1A1AA]">{id}</h4>
            )}
            <pre className="m-0 max-h-96 overflow-y-auto rounded-lg border border-white/6 bg-[#0C0C0E] p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-[#D4D4D8] select-text">
              {text}
            </pre>
          </section>
        ))}
      </CollapsibleContent>
    </Collapsible>
  )
}

function SkillList({
  title,
  skills,
}: {
  readonly title: string
  readonly skills: readonly SkillEntry[]
}): JSX.Element | null {
  if (skills.length === 0) return null
  return (
    <SettingsSection title={title}>
      <SettingsCard>
        {skills.map((skill) => (
          <SkillRow key={skill.id} skill={skill} />
        ))}
      </SettingsCard>
    </SettingsSection>
  )
}

export function SkillsPaneView({ own, reviewed }: SkillLibrary): JSX.Element {
  return (
    <>
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-lg font-semibold">Habilidades</h2>
        <span className="text-(--ink-250)">
          Textos que el agente lee para trabajar mejor. Vienen con Aivora y están en inglés. No se
          instalan habilidades de fuera.
        </span>
      </div>
      <SkillList title="De Aivora" skills={own} />
      <SkillList title="De otros autores, revisadas" skills={reviewed} />
    </>
  )
}

export function SkillsPane(): JSX.Element {
  const [library, setLibrary] = useState<SkillLibrary>({ own: [], reviewed: [] })
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    loadSkillLibrary().then(
      (loaded) => {
        if (current) setLibrary(loaded)
      },
      () => {
        if (current) setFailed(true)
      },
    )
    return () => {
      current = false
    }
  }, [])
  return (
    <>
      <SkillsPaneView {...library} />
      {failed ? (
        <p role="alert" className="m-0 text-sm text-[#FCA5A5]">
          No se pudieron leer las habilidades.
        </p>
      ) : null}
    </>
  )
}
