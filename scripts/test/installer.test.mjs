import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { readBackendEnv } from "../../apps/backend/src/env.ts"
import {
  APP_URL,
  interfaceFile,
  originOf,
  withoutDevelopmentVariables,
  withoutRedirectingSwitches,
} from "../../apps/desktop/src/installed-app.ts"
import { windowMay } from "../../apps/desktop/src/window-permissions.ts"
import { RELEASES_URL } from "../../packages/contracts/src/app-update.ts"
import { inspectPackage, ownerTerms } from "../check-package.mjs"
import { LEGAL_FILES, OFFICIAL_SOURCE, publishTarget } from "../lib/release-source.mjs"
import { releaseVersion } from "../release-version.mjs"

const OWNER = "Persona Inventada"
let folder

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "aivora-installer-"))
})

afterEach(() => {
  rmSync(folder, { recursive: true, force: true })
})

function write(path, content) {
  mkdirSync(dirname(join(folder, path)), { recursive: true })
  writeFileSync(join(folder, path), content)
}

function writeLegalFiles(path) {
  mkdirSync(join(folder, path), { recursive: true })
  for (const file of LEGAL_FILES) {
    copyFileSync(join(import.meta.dirname, "../..", file), join(folder, path, file))
  }
}

describe("the installed app's own origin", () => {
  const origin = originOf(APP_URL)

  it("is accepted by the backend as a bare origin", () => {
    const env = (value) => ({
      AIVORA_BACKEND_TOKEN: "token",
      AIVORA_ALLOWED_ORIGINS: JSON.stringify([value]),
    })
    expect(readBackendEnv(env(origin)).allowedOrigins).toEqual(["aivora://app"])
    for (const wrong of ["aivora://app/", "aivora://app/x", "file://", "null"]) {
      expect(() => readBackendEnv(env(wrong))).toThrow()
    }
  })

  it("keeps the window permissions, and no other address gets them", () => {
    expect(windowMay(origin, "media", APP_URL, ["audio"])).toBe(true)
    expect(windowMay(origin, "media", APP_URL, ["video"])).toBe(false)
    expect(windowMay(origin, "notifications", APP_URL)).toBe(true)
    for (const url of ["aivora://other/", "other://app/", "https://app/", "file:///app", "null"]) {
      expect(windowMay(origin, "notifications", url)).toBe(false)
    }
  })

  it("serves only the files of the interface", () => {
    const root = resolve(folder, "web")
    expect(interfaceFile(root, APP_URL)).toBe(join(root, "index.html"))
    expect(interfaceFile(root, "aivora://app/assets/a%20b.js?v=1")).toBe(
      join(root, "assets", "a b.js"),
    )
    for (const url of [
      "aivora://other/index.html",
      "aivora://app/%2e%2e/main.cjs",
      "aivora://app/..%2fmain.cjs",
      "aivora://app/..%5cmain.cjs",
      "aivora://app/%",
    ]) {
      const served = interfaceFile(root, url)
      expect(served === undefined || served.startsWith(root)).toBe(true)
      expect(served).not.toBe(join(folder, "main.cjs"))
    }
  })

  it("forgets the development variables", () => {
    const env = { AIVORA_RENDERER_URL: "http://x", aivora_shot_path: "x", PATH: "kept" }
    withoutDevelopmentVariables(env)
    expect(env).toEqual({ PATH: "kept" })
  })

  it("drops the arguments that would send the official address to another server", () => {
    const removed = []
    withoutRedirectingSwitches({ removeSwitch: (name) => removed.push(name) })
    expect(removed).toContain("host-resolver-rules")
    expect(removed).toContain("ignore-certificate-errors")
  })
})

describe("the address of the updates", () => {
  it("is the public repository unless the package is a test one", () => {
    const { owner, repo, provider } = publishTarget()
    expect(provider).toBe("github")
    expect(`https://github.com/${owner}/${repo}/releases`).toBe(RELEASES_URL)
  })

  it("can only be this computer in a test package", () => {
    expect(publishTarget("http://127.0.0.1:47831/")).toEqual({
      provider: "generic",
      url: "http://127.0.0.1:47831/",
    })
    for (const other of ["", "https://example.com/", "http://127.0.0.1.example.com:1/"]) {
      expect(() => publishTarget(other)).toThrow("solo puede ser")
    }
  })
})

describe("the content check", () => {
  const ACCOUNT = new URL(RELEASES_URL).pathname.split("/")[1]
  const SOURCE = "resources/app-update.yml"

  beforeEach(() => {
    write(SOURCE, OFFICIAL_SOURCE)
    writeLegalFiles("licenses")
  })

  const check = (runtime = join(folder, "no-electron")) =>
    inspectPackage(folder, {
      owner: [OWNER, "inventada@example.com", ACCOUNT],
      machine: ["D:\\trabajo\\aivora"],
      runtime,
    }).findings.map(({ name, reason }) => `${name}: ${reason}`)

  it("passes a clean package", () => {
    write("licenses/THIRD-PARTY-NOTICES.md", "MIT")
    write("resources/main.cjs", 'const tar = "C:\\\\Windows"; const brew = "/home/linuxbrew/bin/"')
    write("resources/sdk.cjs", 'example = "/home/user/monorepo/CLAUDE.md"')
    expect(check()).toEqual([])
  })

  it.each([
    ["web/a.js.map", "{}", "mapa de código"],
    [
      "web/a.js",
      "//# sourceMappingURL=data:application/json;base64,e30=",
      "mapa de código incrustado",
    ],
    ["test/a.js", "", "archivo de prueba"],
    ["a.test.js", "", "archivo de prueba"],
    ["node_modules/a/index.js", "", "dependencia sin empaquetar"],
    ["ffmpeg.dll", "otro", "FFmpeg, FFprobe o GSAP"],
    ["suites/ffprobe.exe", "", "FFmpeg, FFprobe o GSAP"],
    ["web/gsap.min.js", "", "FFmpeg, FFprobe o GSAP"],
    ["a.exe", "2000-2026 the FFmpeg developers", "código de FFmpeg, FFprobe o GSAP"],
    ["a.js", "/*! @license Copyright 2008-2026, GreenSock. */", "código de FFmpeg, FFprobe o GSAP"],
    ["AGENTS.md", "", "documentación interna"],
    [".env.local", "", "archivo de claves o variables"],
    ["clients.json", "[]", "datos locales"],
    ["a.js", `key = "sk-ant-${"a1".repeat(20)}"`, "clave"],
    ["a.js", `key = "ghp_${"a1".repeat(18)}"`, "clave"],
    ["a.js", `-----BEGIN PRIVATE KEY-----\n${"A1".repeat(32)}`, "clave"],
    ["a.js", 'path = "C:\\\\Users\\\\persona\\\\x"', "ruta de un equipo"],
    ["a.js", 'path = "/home/persona/x"', "ruta de un equipo"],
    ["a.js", 'path = "D:/trabajo/aivora/x"', "ruta del equipo que lo generó"],
    ["a.js", 'path = "d:\\\\trabajo\\\\aivora"', "ruta del equipo que lo generó"],
    ["a.js", "persona inventada", "nombre o correo del owner"],
    ["a.exe", Buffer.from(OWNER, "utf16le"), "nombre o correo del owner"],
    ["a.js", "inventada@example.com", "nombre o correo del owner"],
  ])("refuses %s with %s", (name, content, reason) => {
    write(name, content)
    expect(check()).toContain(`${name}: ${reason}`)
  })

  it("accepts the account only inside the exact address of the releases", () => {
    write("a.js", `open("${RELEASES_URL}/tag/v1.2.3"); all = "${RELEASES_URL}"`)
    expect(check()).toEqual([])
    for (const other of [
      ACCOUNT,
      ACCOUNT.toUpperCase(),
      `https://github.com/${ACCOUNT}`,
      `https://github.com/${ACCOUNT}/other/releases`,
      `${RELEASES_URL}-other`,
      RELEASES_URL.replace("https", "http"),
      `${RELEASES_URL} ${ACCOUNT}`,
    ]) {
      write("a.js", `x = "${other}"`)
      expect(check()).toContain("a.js: nombre o correo del owner")
    }
  })

  it("needs LICENSE and NOTICE exactly as they are in the repository", () => {
    const refused = "missing or different from the one in the repository"
    rmSync(join(folder, "licenses/LICENSE"))
    write("licenses/NOTICE", "otro")
    expect(check()).toEqual([`licenses/LICENSE: ${refused}`, `licenses/NOTICE: ${refused}`])
  })

  it("refuses a package whose updates come from anywhere else", () => {
    const refused = `${SOURCE}: origen de las actualizaciones distinto del oficial`
    for (const other of [
      "provider: generic\nurl: http://127.0.0.1:47831/\nupdaterCacheDirName: aivora-updater\n",
      OFFICIAL_SOURCE.replace("repo: ", "repo: other-"),
      `${OFFICIAL_SOURCE}host: example.com\n`,
      "",
    ]) {
      write(SOURCE, other)
      expect(check()).toContain(refused)
    }
    rmSync(join(folder, SOURCE))
    expect(check()).toEqual([refused])
  })

  it("accepts the ffmpeg.dll that Electron needs only when it is Electron's own", () => {
    const electron = mkdtempSync(join(tmpdir(), "aivora-electron-"))
    writeFileSync(join(electron, "ffmpeg.dll"), "de Electron")
    write("ffmpeg.dll", "de Electron")
    expect(check(electron)).toEqual([])
    write("ffmpeg.dll", "otro")
    expect(check(electron)).toEqual(["ffmpeg.dll: FFmpeg, FFprobe o GSAP"])
    rmSync(electron, { recursive: true })
  })

  it("ignores in Aivora.exe only what Electron already had in the same place", () => {
    const electron = mkdtempSync(join(tmpdir(), "aivora-electron-"))
    const own = `C:\\Users\\compilador\\x ${OWNER.toUpperCase()}`
    writeFileSync(join(electron, "electron.exe"), `${own} --------------------`)
    write("Aivora.exe", `${own} con otro icono`)
    expect(check(electron)).toEqual([])
    write("Aivora.exe", `${own} ${OWNER}`)
    expect(check(electron)).toEqual(["Aivora.exe: nombre o correo del owner"])
    write("Aivora.exe", `${own} C:\\Users\\persona\\x`)
    expect(check(electron)).toEqual(["Aivora.exe: ruta de un equipo"])
    rmSync(electron, { recursive: true })
  })

  it("checks a macOS package against the files of Electron", () => {
    const electron = mkdtempSync(join(tmpdir(), "aivora-electron-"))
    const contents = "Aivora.app/Contents"
    const helper = "Frameworks/Aivora Helper (GPU).app/Contents/MacOS/Aivora Helper (GPU)"
    const original = join(
      electron,
      "Electron.app/Contents",
      helper.replaceAll("Aivora", "Electron"),
    )
    const own = "/Users/compilador/x the FFmpeg developers"
    mkdirSync(dirname(original), { recursive: true })
    writeFileSync(original, `${own} firma de Electron`)
    writeFileSync(join(electron, "LICENSES.chromium.html"), own)
    rmSync(join(folder, SOURCE))
    write(`${contents}/${helper}`, `${own} otra firma`)
    write(`${contents}/Resources/LICENSES.chromium.html`, own)
    rmSync(join(folder, "licenses"), { recursive: true })
    writeLegalFiles(`${contents}/Resources/licenses`)
    const missing = "origen de las actualizaciones distinto del oficial"
    expect(check(electron)).toEqual([`${contents}/Resources/app-update.yml: ${missing}`])
    write(`${contents}/Resources/app-update.yml`, OFFICIAL_SOURCE)
    expect(check(electron)).toEqual([])
    write(`${contents}/${helper}`, `${own} ${OWNER}`)
    expect(check(electron)).toEqual([`${contents}/${helper}: nombre o correo del owner`])
    rmSync(electron, { recursive: true })
  })

  it("looks inside app.asar", () => {
    const secret = Buffer.from('path = "/home/persona/x"')
    const files = {
      "ok.js": { size: 0, offset: "0" },
      web: { files: { "a.js": { size: secret.length, offset: "0" } } },
    }
    const json = Buffer.from(JSON.stringify({ files }))
    const padded = Buffer.alloc(Math.ceil(json.length / 4) * 4)
    json.copy(padded)
    const sizes = Buffer.alloc(16)
    for (const [index, value] of [4, padded.length + 8, padded.length + 4, json.length].entries()) {
      sizes.writeUInt32LE(value, index * 4)
    }
    write("resources/app.asar", Buffer.concat([sizes, padded, secret]))
    expect(check()).toEqual(["resources/app.asar/web/a.js: ruta de un equipo"])
  })

  it("looks for the people of the history, not for the tools", () => {
    const identities = [
      `${OWNER}\tinventada@example.com`,
      "GitHub\tnoreply@github.com",
      "T3 Code\tt3code@users.noreply.github.com",
      "cuenta\t1+cuenta@users.noreply.github.com",
      "",
    ].join("\n")
    expect(ownerTerms("cuenta", identities)).toEqual([
      "cuenta",
      OWNER,
      "inventada@example.com",
      "1+cuenta@users.noreply.github.com",
    ])
  })

  it("does not take the product's own name for a person", () => {
    const identities = `Aivora\taivora@example.com\nAivora de Prueba\tnoreply@example.com`
    expect(ownerTerms("aivora", identities)).toEqual([
      "aivora@example.com",
      "Aivora de Prueba",
      "noreply@example.com",
    ])
  })

  it("never runs without knowing the owner", () => {
    const owner = ownerTerms("aivora", "Aivora\tnoreply@github.com")
    expect(owner).toEqual([])
    expect(() => inspectPackage(folder, { owner, machine: [], runtime: folder })).toThrow()
  })
})

describe("the release tag", () => {
  function repository() {
    const git = (...args) => {
      const own = [
        "-c",
        "user.name=a",
        "-c",
        "user.email=a@example.com",
        "-c",
        "commit.gpgsign=false",
      ]
      return execFileSync("git", [...own, ...args], { cwd: folder, encoding: "utf8" })
    }
    git("init", "--initial-branch=main")
    git("commit", "--allow-empty", "-m", "one")
    git("tag", "v1.2.3")
    git("update-ref", "refs/remotes/origin/main", "HEAD")
    git("commit", "--allow-empty", "-m", "two")
    git("tag", "v1.2.4")
  }

  it("decides the version", () => {
    repository()
    expect(releaseVersion("v1.2.3", folder)).toBe("1.2.3")
  })

  it("must have the form vX.Y.Z", () => {
    for (const tag of ["", "1.2.3", "v1.2", "v1.2.3-beta", "v01.2.3", "v1.2.3\nv1.2.4", "V1.2.3"]) {
      expect(() => releaseVersion(tag, folder)).toThrow("tiene que ser vX.Y.Z")
    }
  })

  it("must be on main", () => {
    repository()
    expect(() => releaseVersion("v1.2.4", folder)).toThrow("no está en main")
    expect(() => releaseVersion("v9.9.9", folder)).toThrow("No se pudo comprobar")
  })
})
