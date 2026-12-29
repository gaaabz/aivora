import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { connect, debuggingArgs, EVIDENCE, pause } from "./lib/installed-app.mjs"

const APP = "/Applications/Aivora.app"
mkdirSync(EVIDENCE, { recursive: true })
const shell = (script) => {
  const { stdout, stderr } = spawnSync("/bin/bash", ["-c", script], {
    encoding: "utf8",
    timeout: 20_000,
  })
  return `${stdout}${stderr}`.trim()
}
const status = async () => {
  const [target] = await (await fetch("http://127.0.0.1:9229/json/list")).json()
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((done) => socket.addEventListener("open", done, { once: true }))
  const answer = new Promise((done) => socket.addEventListener("message", done, { once: true }))
  const expression = `process.mainModule.require("electron").systemPreferences.getMediaAccessStatus("microphone")`
  socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression } }))
  const { result } = JSON.parse((await answer).data)
  socket.close()
  return result.result.value
}
console.log(shell(`tccutil reset Microphone com.aivora.app`))
execFileSync("open", [
  "-a",
  APP,
  "--args",
  ...debuggingArgs(),
  "--inspect=127.0.0.1:9229",
  "--use-fake-device-for-media-stream",
])
const window = await connect()
await pause(4000)
console.log("status before:", await status())
const ask = `navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => { for (const track of stream.getTracks()) track.stop(); return "opened" }, (error) => error.name + ": " + error.message)`
const asked = window.run(ask)
await pause(5000)
shell(`screencapture -x "${EVIDENCE}/microphone-prompt.png"`)
console.log("status while asking:", await status())
console.log(
  shell(
    `osascript -e 'tell application "System Events" to get {name, name of windows} of (processes whose name contains "Notification" or name contains "UserNotification")'`,
  ),
)
console.log(
  shell(
    `osascript -e 'tell application "System Events" to tell process "UserNotificationCenter" to get entire contents of window 1'`,
  ),
)
console.log(
  shell(
    `osascript -e 'tell application "System Events" to tell process "UserNotificationCenter" to click (first button of window 1 whose name starts with "Don")'`,
  ),
)
console.log("answer:", await Promise.race([asked, pause(15_000).then(() => "nobody answered")]))
console.log("status after:", await status())
console.log(
  "second time:",
  await Promise.race([window.run(ask), pause(5_000).then(() => "nobody answered")]),
)
console.log(
  shell(
    `/usr/bin/log show --last 2m --style compact --predicate 'subsystem == "com.apple.TCC"' | grep -iE 'microphone|aivora' | cut -c1-600 | tail -30`,
  ),
)
shell("pkill -9 -f /Applications/Aivora.app")
process.exit(0)
