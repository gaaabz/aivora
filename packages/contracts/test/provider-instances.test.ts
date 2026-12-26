import { describe, expect, it } from "vitest"
import {
  deriveProviderInstanceId,
  humanizeProviderInstanceId,
  parseProviderEvent,
  parseProviderInstanceMutation,
  parseProviderSettings,
  providerInstanceIdError,
  resolveProviderInstanceDisplayName,
  validAccentColor,
} from "../src/index.ts"

describe("provider instance ids", () => {
  it("derives <driver>_<nombre> with accents, symbols and trimming", () => {
    expect(deriveProviderInstanceId("claude", "  Trabajo!! Personal  ")).toBe(
      "claude_trabajo_personal",
    )
    expect(deriveProviderInstanceId("codex", "Mi Cuenta Ñandú")).toBe("codex_mi_cuenta_ñandú")
    expect(deriveProviderInstanceId("claude", "---")).toBe("claude_custom")
    expect(deriveProviderInstanceId("codex", "")).toBe("codex_custom")
  })

  it("caps the derived id at 48 characters", () => {
    const derived = deriveProviderInstanceId("claude", "a".repeat(80))
    expect(derived).toBe(`claude_${"a".repeat(41)}`)
    expect(derived.length).toBe(48)
  })

  it("disambiguates collisions, including the reserved defaults, with _2 and _3", () => {
    expect(deriveProviderInstanceId("claude", "Personal", ["claude_personal"])).toBe(
      "claude_personal_2",
    )
    expect(
      deriveProviderInstanceId("claude", "Personal", ["claude_personal", "claude_personal_2"]),
    ).toBe("claude_personal_3")
    expect(deriveProviderInstanceId("claude", "")).not.toBe("claude")
  })

  it("rejects invalid or repeated ids with the exact messages", () => {
    expect(providerInstanceIdError("")).toBe("El ID de la instancia es obligatorio.")
    expect(providerInstanceIdError(undefined)).toBe("El ID de la instancia es obligatorio.")
    expect(providerInstanceIdError("a".repeat(65))).toBe("El ID debe tener 64 caracteres o menos.")
    expect(providerInstanceIdError("1starts-with-digit")).toBe(
      "El ID debe empezar con una letra y usar solo letras, números, '-' o '_'.",
    )
    expect(providerInstanceIdError("has space")).toBe(
      "El ID debe empezar con una letra y usar solo letras, números, '-' o '_'.",
    )
    expect(providerInstanceIdError("claude_personal", ["claude_personal"])).toBe(
      "Ya existe una instancia llamada 'claude_personal'.",
    )
    expect(providerInstanceIdError("claude_personal", ["claude"])).toBeUndefined()
    expect(providerInstanceIdError("claude")).toBeUndefined()
  })

  it("parses mutations and rejects bad operations and drivers", () => {
    expect(
      parseProviderInstanceMutation({
        operation: "create",
        instanceId: "claude_personal",
        instance: { driver: "claude", displayName: "Claude personal" },
      }),
    ).toEqual({
      ok: true,
      value: {
        operation: "create",
        instanceId: "claude_personal",
        instance: { driver: "claude", displayName: "Claude personal" },
      },
    })
    expect(parseProviderInstanceMutation({ operation: "remove", instanceId: "codex_x" })).toEqual({
      ok: true,
      value: { operation: "remove", instanceId: "codex_x" },
    })
    expect(
      parseProviderInstanceMutation({
        operation: "upsert",
        instanceId: "x1",
        instance: { driver: "acp" },
      }).ok,
    ).toBe(false)
    expect(
      parseProviderInstanceMutation({
        operation: "upsert",
        instanceId: "claude",
        instance: { driver: "codex" },
      }),
    ).toEqual({
      ok: false,
      error: "mutation.instance.driver must match the reserved instance id 'claude'",
    })
    expect(
      parseProviderInstanceMutation({
        operation: "create",
        instanceId: "claude_personal",
        instance: { driver: "codex" },
      }).ok,
    ).toBe(true)
    expect(parseProviderInstanceMutation({ operation: "delete", instanceId: "x1" }).ok).toBe(false)
  })

  it("migrates a legacy per-provider document to instances", () => {
    const parsed = parseProviderSettings({
      version: 1,
      providers: {
        claude: {
          enabled: false,
          binaryPath: "/bin/claude",
          customModels: [{ slug: "m", name: "M" }],
        },
        codex: { homePath: "/h" },
      },
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error("unreachable")
    expect(parsed.value.instances?.["claude"]).toEqual({
      driver: "claude",
      enabled: false,
      config: { binaryPath: "/bin/claude", customModels: [{ slug: "m", name: "M" }] },
    })
    expect(parsed.value.instances?.["codex"]).toEqual({
      driver: "codex",
      config: { homePath: "/h" },
    })
  })
})

describe("provider instance identity", () => {
  it("prefers the own display name, then the humanized id, then the driver name", () => {
    expect(
      resolveProviderInstanceDisplayName({
        driver: "claude",
        driverDisplayName: "Claude Code",
        instanceId: "claude_personal",
        displayName: "Mi cuenta",
      }),
    ).toBe("Mi cuenta")
    expect(
      resolveProviderInstanceDisplayName({
        driver: "claude",
        driverDisplayName: "Claude Code",
        instanceId: "claude_personal",
        displayName: "Claude Code",
      }),
    ).toBe("Claude Personal")
    expect(
      resolveProviderInstanceDisplayName({
        driver: "claude",
        driverDisplayName: "Claude Code",
        instanceId: "claude",
        displayName: "",
      }),
    ).toBe("Claude Code")
    expect(
      resolveProviderInstanceDisplayName({
        driver: "codex",
        driverDisplayName: "Codex",
        instanceId: "codex_trabajo",
        displayName: "   ",
      }),
    ).toBe("Codex Trabajo")
  })

  it("humanizes ids by splitting on _ and - and capitalizing each part", () => {
    expect(humanizeProviderInstanceId("claude_personal-x")).toBe("Claude Personal X")
    expect(humanizeProviderInstanceId("codex")).toBe("Codex")
  })

  it("ignores invalid accent colors", () => {
    expect(validAccentColor("#0aF19c")).toBe("#0aF19c")
    expect(validAccentColor("red")).toBeUndefined()
    expect(validAccentColor("#12345")).toBeUndefined()
    expect(validAccentColor("#1234567")).toBeUndefined()
    expect(validAccentColor(undefined)).toBeUndefined()
  })
})

describe("provider events with instances", () => {
  const baseStatus = {
    id: "claude",
    displayName: "Claude personal",
    enabled: true,
    installed: true,
    version: "2.1.300",
    status: "ready",
    auth: "authenticated",
    models: [],
    supportedRuntimeModes: [],
    reportsContextWindow: true,
    checkedAt: "2026-01-01T00:00:00.000Z",
  }

  it("accepts statuses with instanceId, accentColor and continuationKey", () => {
    const parsed = parseProviderEvent({
      seq: 1,
      type: "provider.status",
      provider: {
        ...baseStatus,
        instanceId: "claude_personal",
        accentColor: "#112233",
        continuationKey: "claude:home:C:\\Users\\a\\.claude_personal",
      },
    })
    expect(parsed).toMatchObject({ kind: "event", event: { type: "provider.status" } })
  })

  it("still accepts old statuses without the new fields", () => {
    const parsed = parseProviderEvent({ seq: 1, type: "provider.status", provider: baseStatus })
    expect(parsed).toMatchObject({ kind: "event", event: { type: "provider.status" } })
  })

  it("accepts selections with and without instanceId inside model switches", () => {
    const item = {
      id: "i1",
      runId: "r1",
      ordinal: 1,
      status: "completed",
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      type: "user_message",
      text: "hola",
      inputIntent: "turn_start",
      modelSwitch: {
        previous: { provider: "claude", model: "m1", options: [] },
        next: { provider: "claude", instanceId: "claude_personal", model: "m2", options: [] },
      },
    }
    const parsed = parseProviderEvent({ seq: 1, type: "item.upserted", item })
    expect(parsed).toMatchObject({ kind: "event", event: { type: "item.upserted" } })
  })
})
