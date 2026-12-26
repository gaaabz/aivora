/**
 * Test fixture: leaves a real zombie behind on any POSIX platform.
 *
 * It spawns a child that exits shortly after, then stops itself with SIGSTOP so its own
 * SIGCHLD handling never runs over that child. Nobody reaps the dead child, so it stays a
 * zombie until the test kills this process (which reparents it and lets init reap it).
 *
 * Copy of `apps/backend/test/fixtures/zombie-parent.mjs`: the acceptance harness's liveness
 * test needs the same real zombie, and the harness is plain ESM with no path into the
 * backend's test tree.
 */
import { spawn } from "node:child_process"

const child = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 150)"], {
  stdio: "ignore",
})

process.stdout.write(`${JSON.stringify({ childPid: child.pid })}\n`, () => {
  // Only after the pid is out, so the test never inspects a pid it has not read.
  process.kill(process.pid, "SIGSTOP")
})

// Never reached while the process is stopped; keeps this fixture alive if SIGSTOP fails.
setInterval(() => {}, 1_000)
