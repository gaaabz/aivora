import { spawn } from "node:child_process"

const agent = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
process.on("SIGTERM", () => {})
setInterval(() => {}, 1_000)
process.send?.({ type: "ready", port: 1 })
process.on("message", () => process.send?.({ agentPid: agent.pid }))
