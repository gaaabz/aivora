import { spawnSync } from "node:child_process"
import { appendFileSync, realpathSync } from "node:fs"
import { pathToFileURL } from "node:url"

const RELEASE_TAG = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/

export function releaseVersion(tag, cwd = process.cwd()) {
  const version = RELEASE_TAG.exec(tag)?.[1]
  if (version === undefined) {
    throw new Error(`The tag "${tag}" is not valid: it must be vX.Y.Z, for example v1.2.3.`)
  }
  const git = (...args) => spawnSync("git", args, { cwd, encoding: "utf8" })
  const { status, stderr } = git("merge-base", "--is-ancestor", `refs/tags/${tag}`, "origin/main")
  if (status === 1) {
    throw new Error(
      `The tag "${tag}" is not on main: merge dev into main and create the release from main.`,
    )
  }
  if (status !== 0) throw new Error(`Could not check the tag "${tag}": ${stderr.trim()}`)
  return version
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const version = releaseVersion(process.env.RELEASE_TAG ?? "")
    appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`)
    console.log(`Version ${version}`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
