import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { readBackendEnv } from "../../apps/backend/src/env.ts"
import {
  APP_URL,
  interfaceFile,
  originOf,
  withoutDevelopmentVariables,
} from "../../apps/desktop/src/installed-app.ts"
import { windowMay } from "../../apps/desktop/src/window-permissions.ts"
import { inspectPackage, ownerTerms } from "../check-package.mjs"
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
})

describe("the content check", () => {
  const check = (runtime = join(folder, "no-electron")) =>
    inspectPackage(folder, {
      owner: [OWNER, "inventada@example.com"],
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
