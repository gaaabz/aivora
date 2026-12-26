import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import {
  createModelManifestSource,
  MODEL_MANIFEST_MAX_BYTES,
  type ModelManifestFetch,
  type ModelManifestResponseLike,
  parseModelManifest,
} from "../model-manifest.ts"
import { createProviderRegistry } from "../registry.ts"

interface TestModel {
  slug: string
  name: string
  status: string
  profile?: string
  adapter?: {
    claudeCode?: {
      minVersion?: string
      maxVersionExclusive?: string
      effortMap?: Record<string, unknown>
    }
  }
}
interface TestSection {
  defaults?: { chat?: string }
  profiles: Record<string, unknown>
  models: TestModel[]
}
interface TestDoc {
  version: number
  updatedAt: string
  providers: { claudeAgent: TestSection; codex: TestSection }
}

function raw(slug = "m1", updatedAt = "2026-01-01T00:00:00Z"): TestDoc {
  return {
    version: 1,
    updatedAt,
    providers: {
      claudeAgent: {
        defaults: { chat: slug },
        profiles: {
          p: {
            capabilities: { optionDescriptors: [{ type: "select", id: "effort" }] },
          },
        },
        models: [{ slug, name: slug.toUpperCase(), status: "current", profile: "p" }],
      },
      codex: { profiles: {}, models: [{ slug: "c1", name: "C1", status: "current" }] },
    },
  }
}

function resp(body: unknown, status = 200): ModelManifestResponseLike {
  const text = typeof body === "string" ? body : JSON.stringify(body)
  return {
    status,
    headers: {
      get: (name) => (name.toLowerCase() === "content-length" ? String(text.length) : null),
    },
    text: async () => text,
  }
}

const root = mkdtempSync(join(tmpdir(), "aivora-manifest-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let counter = 0
function freshDir(): string {
  counter += 1
  const dir = join(root, String(counter))
  mkdirSync(join(dir, "model-catalog"), { recursive: true })
  return dir
}
function writeCache(dir: string, content: string): void {
  writeFileSync(join(dir, "model-catalog", "manifest.json"), content)
}
function makeSource(
  bundled: unknown,
  fetchFn: ModelManifestFetch,
  extra: { env?: Record<string, string | undefined>; nowMs?: () => number; dataDir?: string } = {},
) {
  return createModelManifestSource({ bundled, fetchFn, env: {}, ...extra })
}

describe("the manifest validator", () => {
  it("accepts extra unknown fields and ignores other providers", () => {
    const doc = raw()
    const withExtras = {
      ...doc,
      extra: true,
      providers: {
        ...doc.providers,
        other: { models: "junk" },
        claudeAgent: { ...doc.providers.claudeAgent, compatibility: { x: 1 } },
      },
    }
    const parsed = parseModelManifest(withExtras)
    expect(parsed?.version).toBe(1)
    expect(Object.keys(parsed?.providers ?? {})).toEqual(["claudeAgent", "codex"])
  })

  const rejects: readonly [string, (doc: TestDoc) => void][] = [
    [
      "version other than 1",
      (doc) => {
        doc.version = 2
      },
    ],
    [
      "duplicate slug",
      (doc) =>
        doc.providers.claudeAgent.models.push({ slug: "m1", name: "Again", status: "current" }),
    ],
    [
      "missing profile",
      (doc) =>
        doc.providers.claudeAgent.models.forEach((m) => {
          m.profile = "missing"
        }),
    ],
    [
      "defaults.chat outside the list",
      (doc) => {
        doc.providers.claudeAgent.defaults = { chat: "nope" }
      },
    ],
    [
      "minVersion not below maxVersionExclusive",
      (doc) =>
        doc.providers.claudeAgent.models.forEach((m) => {
          m.adapter = { claudeCode: { minVersion: "2.0.0", maxVersionExclusive: "2.0.0" } }
        }),
    ],
    [
      "claude profile adapter with wrong types",
      (doc) => {
        doc.providers.claudeAgent.profiles["p"] = {
          adapter: { claudeCode: { effortMap: { x: 3 } } },
        }
      },
    ],
  ]
  for (const [name, mutate] of rejects) {
    it(`rejects ${name} as a whole`, () => {
      const doc = raw()
      mutate(doc)
      expect(parseModelManifest(doc)).toBeUndefined()
    })
  }
})

describe("the manifest layers", () => {
  const neverFetch: ModelManifestFetch = async () => {
    throw new Error("must not fetch")
  }

  it("uses the bundled manifest when there is no network or cache", () => {
    const fallback = createModelManifestSource({ env: {}, fetchFn: neverFetch })
    expect(fallback.current().providers.claudeAgent?.models.map((m) => m.slug)).toContain(
      "claude-opus-5-5",
    )
    expect(makeSource(raw(), neverFetch).current().providers.claudeAgent?.defaults?.chat).toBe("m1")
  })

  it("resolves the disk cache by updatedAt and survives corruption", () => {
    const slugWithCache = (content: string) => {
      const dir = freshDir()
      writeCache(dir, content)
      return makeSource(raw(), neverFetch, { dataDir: dir }).current().providers.claudeAgent
        ?.models[0]?.slug
    }
    const cached = (slug: string, updatedAt: string) =>
      JSON.stringify({ fetchedAtMs: 1, manifest: raw(slug, updatedAt) })
    expect(slugWithCache(cached("old", "2025-01-01T00:00:00Z"))).toBe("m1")
    expect(slugWithCache(cached("cached", "2026-01-01T00:00:00Z"))).toBe("cached")
    expect(slugWithCache("not json")).toBe("m1")
  })

  it("replaces the manifest with a valid download and writes the cache", async () => {
    const dir = freshDir()
    const source = makeSource(raw(), async () => resp(raw("m2", "2026-02-01T00:00:00Z")), {
      dataDir: dir,
    })
    await source.refresh("force")
    expect(source.current().providers.claudeAgent?.models[0]?.slug).toBe("m2")
    const cached = JSON.parse(
      readFileSync(join(dir, "model-catalog", "manifest.json"), "utf8"),
    ) as {
      manifest: { updatedAtMs: number }
    }
    expect(cached.manifest.updatedAtMs).toBe(Date.parse("2026-02-01T00:00:00Z"))
  })

  it("reads back the cache it wrote itself after a restart without network", async () => {
    const dir = freshDir()
    const source = makeSource(raw(), async () => resp(raw("m2", "2026-02-01T00:00:00Z")), {
      dataDir: dir,
    })
    await source.refresh("force")
    const restarted = makeSource(raw(), neverFetch, { dataDir: dir })
    expect(restarted.current().providers.claudeAgent?.models.map((model) => model.slug)).toEqual([
      "m2",
    ])
    expect(restarted.current().updatedAtMs).toBe(Date.parse("2026-02-01T00:00:00Z"))
  })

  it("does not date a remote manifest by a numeric updatedAtMs field", () => {
    const doc = raw("m1", "2026-01-01T00:00:00Z") as unknown as Record<string, unknown>
    delete doc["updatedAt"]
    doc["updatedAtMs"] = Date.parse("2026-02-01T00:00:00Z")
    expect(parseModelManifest(doc)?.updatedAtMs).toBe(0)
  })

  it("rejects a download older than the current manifest", async () => {
    const source = makeSource(raw("m1", "2026-02-01T00:00:00Z"), async () =>
      resp(raw("m2", "2026-01-01T00:00:00Z")),
    )
    await source.refresh("force")
    expect(source.current().providers.claudeAgent?.models[0]?.slug).toBe("m1")
  })
})

describe("the manifest refresh", () => {
  it("respects the background and on-demand TTLs", async () => {
    let now = Date.parse("2026-01-01T00:00:00Z")
    const state = { calls: 0 }
    const fetchFn: ModelManifestFetch = async () => {
      state.calls += 1
      return resp(raw(`m${state.calls}`, new Date(now).toISOString()))
    }
    const source = makeSource(raw(), fetchFn, { nowMs: () => now })
    await source.refresh("background")
    await source.refresh("background")
    now += 3_600_000 - 1
    await source.refresh("background")
    expect(state.calls).toBe(1)
    now += 1
    await source.refresh("background")
    expect(state.calls).toBe(2)
    now += 300_000 - 1
    await source.refresh("onDemand")
    expect(state.calls).toBe(2)
    now += 1
    await source.refresh("onDemand")
    expect(state.calls).toBe(3)
  })

  it("backs off after a failure but a forced refresh still goes out", async () => {
    let now = Date.parse("2026-01-01T00:00:00Z")
    const state = { calls: 0 }
    const fetchFn: ModelManifestFetch = async () => {
      state.calls += 1
      throw new Error("network down")
    }
    const source = makeSource(raw(), fetchFn, { nowMs: () => now })
    await source.refresh("background")
    now += 300_000 - 1
    await source.refresh("background")
    expect(state.calls).toBe(1)
    now += 1
    await source.refresh("background")
    await source.refresh("force")
    expect(state.calls).toBe(3)
  })

  it("shares a single in-flight download between simultaneous calls", async () => {
    const state = { calls: 0 }
    let release: () => void = () => undefined
    const blocker = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetchFn: ModelManifestFetch = async () => {
      state.calls += 1
      await blocker
      return resp(raw("m2", "2026-02-01T00:00:00Z"))
    }
    const source = makeSource(raw(), fetchFn)
    const first = source.refresh("force")
    const second = source.refresh("background")
    const third = source.refresh("onDemand")
    expect(state.calls).toBe(1)
    release()
    await Promise.all([first, second, third])
    expect(state.calls).toBe(1)
  })

  it("never fetches when disabled, and rejects a non-https override URL", async () => {
    const state = { calls: 0 }
    const fetchFn: ModelManifestFetch = async () => {
      state.calls += 1
      return resp(raw("m2"))
    }
    const disabled = makeSource(raw(), fetchFn, {
      env: { AIVORA_DISABLE_MODEL_MANIFEST_FETCH: "1" },
    })
    await disabled.refresh("force")
    const http = makeSource(raw(), fetchFn, {
      env: { AIVORA_MODEL_MANIFEST_URL: "http://example.com/m.json" },
    })
    await http.refresh("force")
    expect(state.calls).toBe(0)
    expect(http.current().providers.claudeAgent?.models[0]?.slug).toBe("m1")
  })

  it("rejects a response larger than 1 MiB", async () => {
    const source = makeSource(raw(), async () => resp(" ".repeat(MODEL_MANIFEST_MAX_BYTES + 1)))
    await source.refresh("force")
    expect(source.current().providers.claudeAgent?.models[0]?.slug).toBe("m1")
  })
})

describe("the registry manifest recalculation", () => {
  it("rebuilds cached models from a new manifest without probing", async () => {
    let release: () => void = () => undefined
    const blocker = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetchFn: ModelManifestFetch = async () => {
      await blocker
      return resp(raw("m9", "2026-02-01T00:00:00Z"))
    }
    const source = makeSource(raw(), fetchFn, { env: {} })
    const registry = createProviderRegistry({
      env: {},
      modelManifest: source,
      disabled: ["codex"],
      versionProbe: async () => ({ kind: "ok", version: "2.1.300" }),
    })
    registry.registerProbe("claude", { probeAuth: async () => ({ status: "authenticated" }) })
    const before = (await registry.refresh("claude")).find((status) => status.id === "claude")
    expect(before?.models.map((model) => model.slug)).toContain("m1")
    release()
    await source.refresh("force")
    const after = (await registry.list()).find((status) => status.id === "claude")
    expect(after?.models.map((model) => model.slug)).toContain("m9")
    expect(after?.modelCatalogUpdatedAt).toBe(
      new Date(Date.parse("2026-02-01T00:00:00Z")).toISOString(),
    )
  })
})
