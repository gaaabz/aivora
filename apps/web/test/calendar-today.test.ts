import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { dateFromKey, dateKey, todayIn, watchToday } from "../src/calendario/today"

describe("days", () => {
  it("round-trips the edges of a month, a year and a leap day", () => {
    for (const key of ["2026-01-01", "2026-12-31", "2027-02-28", "2028-02-29"]) {
      expect(dateKey(dateFromKey(key))).toBe(key)
    }
  })

  it("reads the day of the time zone, not the one of the machine", () => {
    const newYear = Date.parse("2027-01-01T00:30:00Z")
    expect(todayIn("UTC", newYear)).toBe("2027-01-01")
    expect(todayIn("America/Lima", newYear)).toBe("2026-12-31")
    expect(todayIn("Pacific/Kiritimati", newYear)).toBe("2027-01-01")
  })

  it("changes day at the midnight of the time zone when the clocks change", () => {
    expect(todayIn("America/New_York", Date.parse("2026-03-08T04:59:59Z"))).toBe("2026-03-07")
    expect(todayIn("America/New_York", Date.parse("2026-03-08T05:00:00Z"))).toBe("2026-03-08")
    expect(todayIn("America/New_York", Date.parse("2026-03-09T03:59:59Z"))).toBe("2026-03-08")
    expect(todayIn("America/New_York", Date.parse("2026-03-09T04:00:00Z"))).toBe("2026-03-09")
  })
})

describe("watchToday", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("reports the new day at midnight and stops when asked", () => {
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 30))
    const days: string[] = []
    const stop = watchToday((now) => days.push(dateKey(now)))
    vi.advanceTimersByTime(29_999)
    expect(days).toEqual(["2026-12-31"])
    vi.advanceTimersByTime(1)
    expect(days.at(-1)).toBe("2027-01-01")
    stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("catches up within a minute when the computer slept through midnight", () => {
    vi.setSystemTime(new Date(2026, 11, 22, 18, 0))
    const days: string[] = []
    const stop = watchToday((now) => days.push(dateKey(now)))
    vi.setSystemTime(new Date(2026, 11, 23, 8, 0))
    vi.advanceTimersByTime(60_000)
    expect(days.at(-1)).toBe("2026-12-23")
    stop()
  })
})
