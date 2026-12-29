import { describe, expect, it } from "vitest"
import { parseRemoteCommand, REMOTE_NAME_LENGTH } from "../src/index.ts"

describe("remote access commands", () => {
  it("keeps only the known fields", () => {
    expect(parseRemoteCommand({ action: "enable", clients: ["c1"] })).toEqual({
      ok: true,
      value: { action: "enable" },
    })
    expect(
      parseRemoteCommand({
        action: "create_code",
        name: " Ana ",
        permission: "person",
        clients: ["c1", "c1"],
      }),
    ).toEqual({
      ok: true,
      value: { action: "create_code", name: "Ana", permission: "person", clients: ["c1"] },
    })
  })

  it.each([
    null,
    { action: "otra" },
    { action: "revoke" },
    { action: "create_code", name: " ", permission: "device" },
    { action: "create_code", name: "a".repeat(REMOTE_NAME_LENGTH + 1), permission: "device" },
    { action: "create_code", name: "Ana", permission: "admin" },
    { action: "create_code", name: "Ana", permission: "person", clients: [] },
    { action: "create_code", name: "Ana", permission: "person", clients: ["../otro"] },
  ])("refuses %j", (input) => {
    expect(parseRemoteCommand(input).ok).toBe(false)
  })
})
