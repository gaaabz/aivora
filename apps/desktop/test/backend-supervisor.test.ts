import { describe, expect, it } from "vitest"
import type { BackendExit, BackendHandle } from "../src/backend.ts"
import { createBackendSupervisor, MAX_RESTARTS } from "../src/backend-supervisor.ts"

const CRASH: BackendExit = { code: 1, signal: null }

function setup(options: { readonly stableMs?: number } = {}) {
  const launches: { die: () => void; stopped: boolean }[] = []
  const restarted: number[] = []
  const lines: string[] = []
  let gaveUp = 0
  let broken = false
  const supervisor = createBackendSupervisor({
    restartDelayMs: 1,
    ...options,
    start: async () => {
      if (broken) throw new Error("no port")
      let die = (): void => undefined
      const exited = new Promise<BackendExit>((resolve) => {
        die = () => resolve(CRASH)
      })
      const launch = { die, stopped: false }
      launches.push(launch)
      const handle: BackendHandle = {
        token: `token-${launches.length}`,
        port: 4000 + launches.length,
        pid: launches.length,
        exited,
        send: () => undefined,
        onMessage: () => () => undefined,
        stop: async () => {
          launch.stopped = true
          die()
        },
      }
      return handle
    },
    onRestarted: (handle) => restarted.push(handle.port),
    onGiveUp: () => {
      gaveUp += 1
    },
    onLog: (line) => lines.push(line),
  })
  return {
    supervisor,
    launches,
    restarted,
    lines,
    gaveUp: () => gaveUp,
    breakStart: (value: boolean) => {
      broken = value
    },
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))

describe("backend supervisor", () => {
  it("records a death and serves a new backend with another port and token", async () => {
    const { supervisor, launches, restarted, lines } = setup()
    await supervisor.start()
    expect(restarted).toEqual([])

    launches[0]?.die()
    await Promise.resolve()
    await Promise.resolve()
    expect(supervisor.current()).toBeUndefined()
    await settle()

    expect(restarted).toEqual([4002])
    expect(supervisor.current()?.token).toBe("token-2")
    expect(lines).toContain("backend died (code=1 signal=null)")
  })

  it("stops trying after the limit, and a retry starts a new count", async () => {
    const { supervisor, launches, gaveUp, breakStart } = setup()
    await supervisor.start()
    breakStart(true)
    launches[0]?.die()
    await settle()
    expect(gaveUp()).toBe(1)
    await settle()
    expect(gaveUp()).toBe(1)

    breakStart(false)
    supervisor.retry()
    await settle()
    expect(supervisor.current()?.port).toBe(4002)
    expect(gaveUp()).toBe(1)
  })

  it("counts backends that die soon after they are ready", async () => {
    const { supervisor, launches, gaveUp } = setup()
    await supervisor.start()
    for (let death = 0; death <= MAX_RESTARTS; death += 1) {
      launches.at(-1)?.die()
      await settle()
    }
    expect(launches).toHaveLength(MAX_RESTARTS + 1)
    expect(gaveUp()).toBe(1)
  })

  it("forgets old deaths once a backend has been stable", async () => {
    const { supervisor, launches, gaveUp } = setup({ stableMs: 0 })
    await supervisor.start()
    for (let death = 0; death <= MAX_RESTARTS + 1; death += 1) {
      launches.at(-1)?.die()
      await settle()
    }
    expect(launches).toHaveLength(MAX_RESTARTS + 3)
    expect(gaveUp()).toBe(0)
  })

  it("never restarts a backend it stopped, nor one waiting for its restart", async () => {
    const running = setup()
    await running.supervisor.start()
    await running.supervisor.stop()
    await settle()
    expect(running.launches).toHaveLength(1)
    expect(running.launches[0]?.stopped).toBe(true)

    const waiting = setup()
    await waiting.supervisor.start()
    waiting.launches[0]?.die()
    await Promise.resolve()
    await Promise.resolve()
    await waiting.supervisor.stop()
    waiting.supervisor.retry()
    await settle()
    expect(waiting.launches).toHaveLength(1)
  })
})
