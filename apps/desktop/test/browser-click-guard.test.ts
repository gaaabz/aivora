import { describe, expect, it } from "vitest"
import { type ClickTarget, clickProblem, isReadablePage } from "../src/browser-click-guard.ts"

function target(role: string, name: string, extra: Partial<ClickTarget> = {}): ClickTarget {
  return { role, name, labels: [], field: false, ...extra }
}

describe("what the agent may click", () => {
  it.each([
    "Ver más",
    "... más",
    "See more",
    "Siguiente",
    "Next photo",
    "Cerrar",
    "Ver los 23 comentarios",
    "View all 1,204 comments",
    "Ahora no",
    "Iniciar sesión",
  ])("reads with the button %s", (name) => {
    expect(clickProblem(target("button", name))).toBeUndefined()
  })

  it.each([
    "Publicar",
    "Post",
    "Publicación",
    "Comentar",
    "Reply",
    "Me gusta",
    "Like",
    "Seguir",
    "Follow",
    "Siguiendo",
    "Mensaje",
    "Send message",
    "Comprar",
    "Buy now",
    "Eliminar",
    "Delete",
    "Guardar",
    "Configuración",
    "Compartir",
    "Bloquear",
    "",
    "Xyz",
  ])("refuses the button %s", (name) => {
    expect(clickProblem(target("button", name))).toBeDefined()
  })

  it("follows links to public pages and no others", () => {
    const link = (href: string, name = "Sol") => clickProblem(target("link", name, { link: href }))
    expect(link("https://www.instagram.com/p/abc/")).toBeUndefined()
    expect(link("https://www.instagram.com/accounts/login/", "Log in")).toBeUndefined()
    expect(link("https://www.instagram.com/direct/inbox/")).toBeDefined()
    expect(link("https://www.instagram.com/accounts/edit/")).toBeDefined()
    expect(link("https://www.facebook.com/sharer/sharer.php?u=x")).toBeDefined()
    expect(link("https://business.facebook.com/latest")).toBeDefined()
    expect(link("https://example.com/")).toBeDefined()
    expect(link("https://www.instagram.com/sol/", "Seguir")).toBeDefined()
    expect(clickProblem(target("link", "Sol"))).toBeDefined()
  })

  it("does not take a long caption for an action", () => {
    const name = `Foto de Sol. ${"Comenta y comparte con tus amigos. ".repeat(4)}`
    const link = "https://www.instagram.com/p/abc/"
    expect(clickProblem(target("link", name, { link, labels: [name] }))).toBeUndefined()
  })

  it("refuses an action inside a readable element, fields and unknown roles", () => {
    const link = "https://www.instagram.com/p/abc/"
    expect(clickProblem(target("link", "Sol", { link, labels: ["Me gusta"] }))).toBeDefined()
    expect(clickProblem(target("button", "Ver más", { field: true }))).toBeDefined()
    expect(clickProblem(target("switch", "Ver más"))).toBeDefined()
  })
})

describe("the pages the agent may see", () => {
  it.each([
    ["https://www.instagram.com/sol/", true],
    ["https://www.tiktok.com/@sol/video/1", true],
    ["https://www.facebook.com/share/p/abc/", true],
    ["https://www.facebook.com/messages/t/1", false],
    ["https://www.instagram.com/create/select/", false],
    ["https://www.tiktok.com/upload", false],
    ["https://business.facebook.com/", false],
    ["https://example.com/", false],
  ])("%s", (url, readable) => {
    expect(isReadablePage(url)).toBe(readable)
  })
})
