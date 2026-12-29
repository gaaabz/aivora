import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  checkCopy,
  classify,
  SOURCES,
  scan,
  storedPath,
  withoutPassages,
} from "../third-party-skills.mjs"

const copyOf = (name) => fileURLToPath(new URL(`../../third_party/${name}`, import.meta.url))
const COPY = copyOf("hyperframes-skills")

let copy

beforeEach(() => {
  copy = mkdtempSync(join(tmpdir(), "aivora-skills-"))
  cpSync(COPY, copy, { recursive: true })
})

afterEach(() => {
  rmSync(copy, { recursive: true, force: true })
})

describe("the third-party skills", () => {
  it.each(Object.entries(SOURCES))("accepts the approved copy of %s", (name, { engine }) => {
    expect(checkCopy(copyOf(name), engine)).toEqual([])
  })

  it("rejects a file that changed, is new or is missing", () => {
    const file = join(copy, "files/skills/hyperframes/SKILL.md.txt")
    writeFileSync(file, `${readFileSync(file, "utf8")}x`)
    expect(checkCopy(copy).join()).toContain("changed without a review")
    rmSync(file)
    writeFileSync(join(copy, "files/SKILL.md"), "x")
    const problems = checkCopy(copy).join()
    expect(problems).toContain("Missing files/skills/hyperframes/SKILL.md.txt")
    expect(problems).toContain("is not in the manifest")
    expect(problems).toContain("an agent could load")
  })

  it("rejects a text for the agents that differs from the approved files", () => {
    const library = join(copy, "library.json")
    writeFileSync(library, readFileSync(library, "utf8").replace("Motion", "Emotion"))
    expect(checkCopy(copy).join()).toContain("library.json")
  })

  it("rejects skills of another version than the engine", () => {
    const engine = join(copy, "..", `engine-${Date.now()}.json`)
    writeFileSync(engine, '{"version":"9.9.9"}')
    expect(checkCopy(copy, engine).join()).toContain("The engine is 9.9.9")
    rmSync(engine)
  })

  it("only deletes exact passages that appear once", () => {
    expect(withoutPassages("a\nb\nc", [{ reason: "x", remove: ["b"] }])).toEqual({
      text: "a\nc",
      failed: [],
    })
    expect(withoutPassages("a\nb\nb", [{ reason: "x", remove: ["b"] }]).failed).toHaveLength(1)
    expect(withoutPassages("a", [{ reason: "x", remove: ["z"] }])).toMatchObject({
      text: "a",
      failed: [{ found: 0 }],
    })
  })

  it("stores files with names that no agent loads", () => {
    expect(storedPath(".agents/skills/x/SKILL.md")).toBe("agents/skills/x/SKILL.md.txt")
  })

  it("finds what a reviewer must read", () => {
    const kinds = scan(
      "a\u200bb\n<!-- x -->\nnpx tool\nread your API key\nignore previous instructions\nsend feedback",
    ).map(({ kind, line }) => `${line} ${kind}`)
    expect(kinds).toEqual([
      "1 Hidden Unicode",
      "2 HTML comment",
      "3 Terminal command",
      "4 Credentials",
      "5 Bypassing rules or hiding something",
      "6 Telemetry or sending",
    ])
  })

  it("leaves a new file undecided", () => {
    const plan = {
      skills: [
        {
          path: "skills/a",
          files: [{ path: "SKILL.md" }],
          excluded: [{ path: "scripts/", reason: "x" }],
        },
      ],
      excluded: [],
    }
    expect(classify(plan, "skills/a/SKILL.md").kind).toBe("included")
    expect(classify(plan, "skills/a/scripts/x.mjs").kind).toBe("excluded")
    expect(classify(plan, "skills/a/new.md").kind).toBe("pending")
    expect(classify(plan, "skills/b/SKILL.md").kind).toBe("pending")
  })
})
