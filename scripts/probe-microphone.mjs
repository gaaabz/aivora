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
const TCC = `"$HOME/Library/Application Support/com.apple.TCC/TCC.db"`
const ask = `navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => { for (const track of stream.getTracks()) track.stop(); return "opened" }, (error) => error.name + ": " + error.message)`
for (const [name, value] of [
  ["not asked yet", undefined],
  ["denied in the system", 0],
  ["allowed in the system", 2],
]) {
  shell("tccutil reset Microphone com.aivora.app")
  if (value !== undefined) {
    console.log(
      shell(
        `sqlite3 ${TCC} "INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, indirect_object_identifier, flags) VALUES ('kTCCServiceMicrophone', 'com.aivora.app', 0, ${value}, 2, 1, 'UNUSED', 0)"; killall tccd`,
      ),
    )
  }
  execFileSync("open", [
    ...["-a", APP, "--args", ...debuggingArgs(), "--inspect=127.0.0.1:9229"],
    "--use-fake-device-for-media-stream",
  ])
  const window = await connect()
  await pause(3000)
  const asked = window.run(ask)
  const answer = await Promise.race([asked, pause(12_000).then(() => "waiting for the person")])
  console.log(`${name}: ${answer}`)
  if (value === undefined) {
    shell(`screencapture -x "${EVIDENCE}/microphone-prompt.png"`)
    console.log(
      shell(
        `osascript -e 'tell application "System Events" to get name of every process whose (count of windows) > 0'`,
      ),
    )
    console.log(
      shell(
        `/usr/bin/log show --last 1m --style compact --predicate 'subsystem == "com.apple.TCC"' | grep PROMPTING | cut -c1-400`,
      ),
    )
  }
  window.close()
  shell("pkill -9 -f [/]Applications/Aivora.app; sleep 2")
}
process.exit(0)
