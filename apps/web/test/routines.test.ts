import type { Routine } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { RoutineRow } from "../src/routines/routine-row"
import { outcomeText, scheduleText } from "../src/routines/routines-model"

const ROUTINE: Routine = {
  id: "a",
  clientId: "acme",
  prompt: "Prepara ideas",
  days: [1, 3, 5],
  time: "09:00",
  selection: { provider: "claude", model: "some-model", options: [] },
  runtimeMode: "approval-required",
  enabled: false,
  handledUntil: 0,
}

describe("routines", () => {
  it("say the days and the time", () => {
    expect(scheduleText(ROUTINE)).toBe("Lunes, miércoles y viernes a las 09:00")
    expect(scheduleText({ days: [0], time: "10:00" })).toBe("Domingo a las 10:00")
    expect(scheduleText({ days: [0, 1, 2, 3, 4, 5, 6], time: "10:00" })).toBe(
      "Todos los días a las 10:00",
    )
  })

  it("explain a time that was not done", () => {
    expect(outcomeText({ at: 0, result: "missed" })).toContain("Aivora estaba cerrada")
    expect(outcomeText({ at: 0, result: "failed", message: "sin red" })).toContain("sin red")
  })

  it("show the pause, the access mode and the test button", () => {
    const html = renderToStaticMarkup(
      createElement(RoutineRow, {
        routine: ROUTINE,
        client: undefined,
        busy: false,
        onCommand: () => undefined,
        onEdit: () => undefined,
        onOpen: undefined,
      }),
    )
    expect(html).toContain("En pausa")
    expect(html).toContain("Supervisado")
    expect(html).toContain("Probar ahora")
    expect(html).not.toContain("Abrir conversación")
  })
})
