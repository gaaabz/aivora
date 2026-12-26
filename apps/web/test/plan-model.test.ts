import { describe, expect, it, vi } from "vitest"
import {
  COPIED_LABEL,
  COPY_FAILED_MESSAGE,
  COPY_LABEL,
  copyPlan,
  isPlanCollapsible,
  PLAN_FILENAME,
  PLAN_PREVIEW_LINES,
  planDownload,
  planPreview,
  planToggleLabel,
  todoStatusLabel,
} from "../src/chat/plan-model"

const lines = (count: number): string =>
  Array.from({ length: count }, (_, index) => `línea ${index + 1}`).join("\n")

describe("collapse and expand", () => {
  it("shows only the first lines when collapsed", () => {
    const preview = planPreview(lines(PLAN_PREVIEW_LINES + 5), false)
    expect(preview.split("\n")).toHaveLength(PLAN_PREVIEW_LINES)
    expect(preview.startsWith("línea 1\n")).toBe(true)
  })

  it("shows the whole plan when expanded", () => {
    const markdown = lines(PLAN_PREVIEW_LINES + 5)
    expect(planPreview(markdown, true)).toBe(markdown)
  })

  it("is collapsible only when it exceeds the preview", () => {
    expect(isPlanCollapsible(lines(PLAN_PREVIEW_LINES))).toBe(false)
    expect(isPlanCollapsible(lines(PLAN_PREVIEW_LINES + 1))).toBe(true)
    expect(planPreview(lines(3), false)).toBe(lines(3))
  })

  it("labels the toggle", () => {
    expect(planToggleLabel(false)).toBe("Expandir plan")
    expect(planToggleLabel(true)).toBe("Contraer plan")
  })
})

describe("copyPlan", () => {
  it("writes the full markdown", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const markdown = lines(PLAN_PREVIEW_LINES + 5)
    await expect(copyPlan(markdown, { writeText })).resolves.toBe("copied")
    expect(writeText).toHaveBeenCalledExactlyOnceWith(markdown)
  })

  it("is unavailable without a clipboard", async () => {
    await expect(copyPlan("# Plan", undefined)).resolves.toBe("unavailable")
  })

  it("is unavailable when writing rejects", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"))
    await expect(copyPlan("# Plan", { writeText })).resolves.toBe("unavailable")
  })

  it("exposes the exact copy texts", () => {
    expect(COPY_LABEL).toBe("Copiar al portapapeles")
    expect(COPIED_LABEL).toBe("¡Copiado!")
    expect(COPY_FAILED_MESSAGE).toBe("No se pudo copiar el plan")
  })
})

describe("planDownload", () => {
  it("builds plan.md with the full markdown", async () => {
    const markdown = "# Plan\n\n- paso"
    const file = planDownload(markdown)
    expect(file.filename).toBe(PLAN_FILENAME)
    expect(file.filename).toBe("plan.md")
    expect(file.blob.type).toContain("text/markdown")
    expect(await file.blob.text()).toBe(markdown)
  })
})

describe("todoStatusLabel", () => {
  it("names each status", () => {
    expect(todoStatusLabel("pending")).toBe("Pendiente")
    expect(todoStatusLabel("running")).toBe("En curso")
    expect(todoStatusLabel("completed")).toBe("Completado")
  })
})
