import { describe, expect, it } from "vitest"

import {
  PROVIDER_SETTINGS_LIMITS,
  type ProviderSettings,
  parseProviderSecrets,
  parseProviderSettings,
} from "../src/index.ts"

const full: ProviderSettings = {
  version: 1,
  providers: {
    claude: {
      enabled: true,
      binaryPath: "~/bin/claude",
      homePath: "C:\\Users\\a\\.claude",
      launchArgs: "--verbose",
      customModels: [{ slug: "my-model", name: "My model" }],
      environment: [
        { name: "PLAIN_VAR", sensitive: false, value: "plain-secret-ish-value" },
        { name: "API_TOKEN", sensitive: true, configured: true },
        { name: "NEW_TOKEN", sensitive: true, value: "hunter2-value" },
      ],
    },
    codex: { enabled: false },
  },
}

function expectError(input: unknown, secretFragment?: string): string {
  const result = parseProviderSettings(input)
  expect(result.ok).toBe(false)
  if (result.ok) throw new Error("unreachable")
  expect(result.error.length).toBeGreaterThan(0)
  if (secretFragment) expect(result.error).not.toContain(secretFragment)
  return result.error
}

describe("parseProviderSettings", () => {
  it("accepts a complete legacy document and migrates it to instances", () => {
    const result = parseProviderSettings(full)
    expect(result).toEqual({
      ok: true,
      value: {
        version: 1,
        instances: {
          claude: {
            driver: "claude",
            enabled: true,
            environment: [
              { name: "PLAIN_VAR", sensitive: false, value: "plain-secret-ish-value" },
              { name: "API_TOKEN", sensitive: true, configured: true },
              { name: "NEW_TOKEN", sensitive: true, value: "hunter2-value" },
            ],
            config: {
              binaryPath: "~/bin/claude",
              homePath: "C:\\Users\\a\\.claude",
              launchArgs: "--verbose",
              customModels: [{ slug: "my-model", name: "My model" }],
            },
          },
          codex: { driver: "codex", enabled: false },
        },
        providers: full.providers,
      },
    })
  })

  it("accepts an empty providers map and entries with no fields", () => {
    expect(parseProviderSettings({ version: 1, providers: {} })).toEqual({
      ok: true,
      value: { version: 1, instances: {}, providers: {} },
    })
    expect(parseProviderSettings({ version: 1, providers: { codex: {} } })).toEqual({
      ok: true,
      value: {
        version: 1,
        instances: { codex: { driver: "codex" } },
        providers: { codex: {} },
      },
    })
  })

  it("drops unknown fields from the validated value", () => {
    const result = parseProviderSettings({
      version: 1,
      extra: 1,
      providers: { claude: { enabled: true, shadowHomePath: "x" } },
    })
    expect(result).toEqual({
      ok: true,
      value: {
        version: 1,
        instances: { claude: { driver: "claude", enabled: true } },
        providers: { claude: { enabled: true } },
      },
    })
  })

  it.each([
    ["null", null],
    ["array", []],
    ["string", "x"],
    ["missing version", { providers: {} }],
    ["wrong version", { version: 2, providers: {} }],
    ["missing providers", { version: 1 }],
    ["providers array", { version: 1, providers: [] }],
    ["unknown provider", { version: 1, providers: { gemini: {} } }],
    ["acp provider", { version: 1, providers: { acp: {} } }],
    ["entry not an object", { version: 1, providers: { claude: "x" } }],
    ["enabled string", { version: 1, providers: { claude: { enabled: "yes" } } }],
    ["binaryPath number", { version: 1, providers: { claude: { binaryPath: 1 } } }],
    ["homePath null", { version: 1, providers: { claude: { homePath: null } } }],
    ["launchArgs array", { version: 1, providers: { claude: { launchArgs: ["a"] } } }],
    ["customModels object", { version: 1, providers: { claude: { customModels: {} } } }],
    [
      "model slug number",
      { version: 1, providers: { claude: { customModels: [{ slug: 1, name: "n" }] } } },
    ],
    [
      "model missing name",
      { version: 1, providers: { claude: { customModels: [{ slug: "s" }] } } },
    ],
    [
      "model empty slug",
      { version: 1, providers: { claude: { customModels: [{ slug: "", name: "n" }] } } },
    ],
    ["environment object", { version: 1, providers: { claude: { environment: {} } } }],
    ["env entry string", { version: 1, providers: { claude: { environment: ["A"] } } }],
    [
      "env sensitive missing",
      { version: 1, providers: { claude: { environment: [{ name: "A" }] } } },
    ],
    [
      "env sensitive string",
      { version: 1, providers: { claude: { environment: [{ name: "A", sensitive: "no" }] } } },
    ],
    [
      "env value number",
      {
        version: 1,
        providers: { claude: { environment: [{ name: "A", sensitive: false, value: 1 }] } },
      },
    ],
    [
      "env configured string",
      {
        version: 1,
        providers: { claude: { environment: [{ name: "A", sensitive: true, configured: "y" }] } },
      },
    ],
  ])("rejects %s", (_label, input) => {
    expectError(input)
  })

  it.each(["", "1A", "A-B", "A B", "A=B", "ÑAME", "A\nB"])("rejects env name %j", (name) => {
    expectError({
      version: 1,
      providers: { claude: { environment: [{ name, sensitive: false, value: "v" }] } },
    })
  })

  it.each(["A", "_a", "PATH", "A_1_b"])("accepts env name %j", (name) => {
    expect(
      parseProviderSettings({
        version: 1,
        providers: { claude: { environment: [{ name, sensitive: false }] } },
      }).ok,
    ).toBe(true)
  })

  it("rejects duplicate env names per provider but allows the same name across providers", () => {
    const dup = {
      version: 1,
      providers: {
        claude: {
          environment: [
            { name: "A", sensitive: false, value: "dup-value-1" },
            { name: "A", sensitive: false, value: "dup-value-2" },
          ],
        },
      },
    }
    const error = expectError(dup, "dup-value")
    expect(error).toContain("duplicate")
    const across = {
      version: 1,
      providers: {
        claude: { environment: [{ name: "A", sensitive: false }] },
        codex: { environment: [{ name: "A", sensitive: false }] },
      },
    }
    expect(parseProviderSettings(across).ok).toBe(true)
  })

  it("rejects over-long strings and lists", () => {
    const L = PROVIDER_SETTINGS_LIMITS
    const entry = (fields: Record<string, unknown>) => ({
      version: 1,
      providers: { claude: fields },
    })
    expectError(entry({ binaryPath: "a".repeat(L.pathLength + 1) }))
    expectError(entry({ homePath: "a".repeat(L.pathLength + 1) }))
    expectError(entry({ launchArgs: "a".repeat(L.launchArgsLength + 1) }))
    expectError(entry({ customModels: [{ slug: "a".repeat(L.modelFieldLength + 1), name: "n" }] }))
    expectError(entry({ customModels: [{ slug: "s", name: "a".repeat(L.modelFieldLength + 1) }] }))
    expectError(
      entry({
        customModels: Array.from({ length: L.customModels + 1 }, (_, i) => ({
          slug: `s${i}`,
          name: "n",
        })),
      }),
    )
    expectError(
      entry({ environment: [{ name: "A".repeat(L.envNameLength + 1), sensitive: false }] }),
    )
    expectError(
      entry({
        environment: [{ name: "A", sensitive: false, value: "a".repeat(L.envValueLength + 1) }],
      }),
    )
    expectError(
      entry({
        environment: Array.from({ length: L.environment + 1 }, (_, i) => ({
          name: `V${i}`,
          sensitive: false,
        })),
      }),
    )
    expect(parseProviderSettings(entry({ binaryPath: "a".repeat(L.pathLength) })).ok).toBe(true)
  })

  it("never echoes an environment value in an error", () => {
    expectError(
      {
        version: 1,
        providers: {
          claude: {
            environment: [{ name: "bad-name", sensitive: true, value: "topsecret-value" }],
          },
        },
      },
      "topsecret-value",
    )
    expectError(
      {
        version: 1,
        providers: {
          claude: {
            environment: [
              { name: "A", sensitive: true, value: "topsecret-value", configured: "x" },
            ],
          },
        },
      },
      "topsecret-value",
    )
    expectError(
      {
        version: 1,
        providers: {
          claude: {
            environment: [
              {
                name: "A",
                sensitive: true,
                value: "x".repeat(PROVIDER_SETTINGS_LIMITS.envValueLength + 1),
              },
            ],
          },
        },
      },
      "xxxxxxxx",
    )
  })

  it("does not mutate its input", () => {
    const input = structuredClone(full)
    parseProviderSettings(input)
    expect(input).toEqual(full)
  })
})

describe("parseProviderSecrets", () => {
  it("accepts a secrets payload and migrates it to instances", () => {
    const payload = { providers: { claude: { API_TOKEN: "abc" }, codex: {} } }
    expect(parseProviderSecrets(payload)).toEqual({
      ok: true,
      value: {
        instances: { claude: { API_TOKEN: "abc" }, codex: {} },
        providers: payload.providers,
      },
    })
  })

  it("accepts an empty payload", () => {
    expect(parseProviderSecrets({ providers: {} })).toEqual({
      ok: true,
      value: { instances: {}, providers: {} },
    })
  })

  it.each([
    ["null", null],
    ["missing providers", {}],
    ["providers array", { providers: [] }],
    ["unknown provider", { providers: { gemini: { A: "v" } } }],
    ["entry array", { providers: { claude: [] } }],
    ["value number", { providers: { claude: { A: 1 } } }],
    ["bad name", { providers: { claude: { "a-b": "v" } } }],
  ])("rejects %s", (_label, input) => {
    expect(parseProviderSecrets(input).ok).toBe(false)
  })

  it("rejects over-long values and names without echoing the value", () => {
    const long = "s3cr3t".repeat(PROVIDER_SETTINGS_LIMITS.envValueLength)
    const tooLong = parseProviderSecrets({ providers: { claude: { A: long } } })
    expect(tooLong.ok).toBe(false)
    if (!tooLong.ok) expect(tooLong.error).not.toContain("s3cr3t")
    const badName = parseProviderSecrets({ providers: { claude: { "bad-name": "s3cr3t" } } })
    expect(badName.ok).toBe(false)
    if (!badName.ok) expect(badName.error).not.toContain("s3cr3t")
  })
})
