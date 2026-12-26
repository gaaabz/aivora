import { describe, expect, it } from "vitest"
import { lastSlot, parseRoutineCommand, parseRoutines } from "../src/index.ts"

const CONTENT = {
  clientId: "acme",
  prompt: "Prepara ideas",
  days: [1, 3],
  time: "09:30",
  selection: { provider: "claude", model: "some-model", options: [] },
  runtimeMode: "approval-required",
}

describe("routine contract", () => {
  it("accepts the commands of the person and drops unknown fields", () => {
    expect(parseRoutineCommand({ kind: "create", ...CONTENT, enabled: true })).toEqual({
      kind: "create",
      ...CONTENT,
    })
    expect(parseRoutineCommand({ kind: "enable", id: "a", enabled: true })).toEqual({
      kind: "enable",
      id: "a",
      enabled: true,
    })
    expect(parseRoutineCommand({ kind: "try", id: "a" })).toEqual({ kind: "try", id: "a" })
  })

  it.each([
    ["no days", { days: [] }],
    ["a repeated day", { days: [1, 1] }],
    ["a day outside the week", { days: [7] }],
    ["an impossible time", { time: "24:00" }],
    ["an empty prompt", { prompt: "  " }],
    ["an unknown access mode", { runtimeMode: "root" }],
    ["a selection without model", { selection: { provider: "claude", options: [] } }],
  ])("refuses %s", (_name, change) => {
    expect(parseRoutineCommand({ kind: "create", ...CONTENT, ...change })).toBeUndefined()
  })

  it("refuses a list with a damaged or repeated routine", () => {
    const stored = { id: "a", ...CONTENT, enabled: true, handledUntil: 1 }
    expect(parseRoutines([stored])).toEqual([stored])
    expect(parseRoutines([stored, stored])).toBeUndefined()
    expect(parseRoutines([{ ...stored, handledUntil: "1" }])).toBeUndefined()
  })

  it("finds the last time that is not in the future", () => {
    const at = (day: number, hour: number, minute: number): number =>
      new Date(2026, 5, day, hour, minute).getTime()
    expect(lastSlot(CONTENT, at(3, 9, 30))).toBe(at(3, 9, 30))
    expect(lastSlot(CONTENT, at(3, 9, 29))).toBe(at(1, 9, 30))
    expect(lastSlot({ days: [1], time: "09:30" }, at(8, 9, 0))).toBe(at(1, 9, 30))
  })
})
