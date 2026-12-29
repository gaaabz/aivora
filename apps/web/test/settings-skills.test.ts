import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { SkillsPaneView } from "../src/settings/panes/skills-pane"
import { loadSkillLibrary, ownSkill, reviewedSkills } from "../src/settings/skill-library"

const MANIFEST = {
  source: { repository: "someone/texts", version: "1.2.3", commit: "abc", license: "MIT" },
  approval: { date: "2026-12-01" },
  skills: [
    { path: "skills/hooks", why: "Enseña a empezar.", files: [{ id: "hooks" }] },
    { path: "skills/gone", why: "Sin texto.", files: [{ id: "gone" }] },
  ],
}

describe("skill library", () => {
  it("takes origin, licence and review date from the manifest and skips skills without text", () => {
    const skills = reviewedSkills(MANIFEST, { documents: [{ id: "hooks", text: "Start here" }] })
    expect(skills).toEqual([
      {
        id: "someone/texts/skills/hooks",
        name: "hooks",
        purpose: "Enseña a empezar.",
        author: "someone",
        license: "MIT",
        version: "1.2.3",
        reviewed: "2026-12-01",
        source: "https://github.com/someone/texts/tree/abc",
        texts: [{ id: "hooks", text: "Start here" }],
      },
    ])
  })

  it("names a new own skill by its first line", () => {
    const skill = ownSkill({
      id: "aivora.skill.new",
      version: "1.0.0",
      document: ["# New", "Text"],
    })
    expect(skill).toMatchObject({ name: "new", purpose: "New", texts: [{ text: "# New\nText" }] })
  })

  it("finds every shipped skill with its text", async () => {
    const { own, reviewed } = await loadSkillLibrary()
    expect(own.map(({ id }) => id)).toContain("aivora.skill.video")
    expect(new Set(reviewed.map(({ author }) => author))).toEqual(
      new Set(["heygen-com", "blacktwist", "yaxeen"]),
    )
    for (const { texts } of [...own, ...reviewed]) expect(texts.length).toBeGreaterThan(0)
  })

  it("shows who wrote each skill and when it was reviewed", () => {
    const reviewed = reviewedSkills(MANIFEST, { documents: [{ id: "hooks", text: "Start here" }] })
    const html = renderToStaticMarkup(createElement(SkillsPaneView, { own: [], reviewed }))
    expect(html).toContain("Autor: someone · Licencia: MIT · Versión 1.2.3")
    expect(html).toContain("Revisada el 2026-12-01")
  })
})
