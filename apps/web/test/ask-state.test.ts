import type { UserQuestion } from "@aivora/contracts"
import { describe, expect, it } from "vitest"
import {
  canAdvance,
  currentQuestion,
  goBack,
  initialAsk,
  isOptionSelected,
  pickOption,
  pressedDigit,
  primaryAction,
  primaryLabel,
  typeOther,
} from "../src/chat/ask-state"

const option = (label: string): UserQuestion["options"][number] => ({ label, description: "" })

const tone: UserQuestion = {
  id: "tone",
  header: "Tono",
  question: "¿Qué tono?",
  options: [option("Cálido"), option("Festivo"), option("Sobrio")],
}

const networks: UserQuestion = {
  id: "networks",
  header: "Redes",
  question: "¿En qué redes?",
  multiSelect: true,
  required: true,
  options: [option("Instagram"), option("Facebook"), option("TikTok")],
}

describe("answer rules", () => {
  it("a required question without an answer blocks the submit", () => {
    const state = initialAsk([tone])
    expect(canAdvance([tone], state)).toBe(false)
    expect(primaryAction([tone], state)).toEqual({ state, answers: null })
  })

  it("an optional single question left unselected is omitted from the result", () => {
    const optional: UserQuestion = { ...tone, required: false }
    const state = initialAsk([optional, networks])
    expect(canAdvance([optional, networks], state)).toBe(true)
    const next = primaryAction([optional, networks], state).state
    const answered = pickOption([optional, networks], next, 0)
    expect(primaryAction([optional, networks], answered).answers).toEqual({
      networks: ["Instagram"],
    })
  })

  it("an optional multiple question left empty answers an empty list", () => {
    const optional: UserQuestion = { ...networks, required: false }
    const state = initialAsk([optional])
    expect(canAdvance([optional], state)).toBe(true)
    expect(primaryAction([optional], state).answers).toEqual({ networks: [] })
  })

  it("a single choice is only sent on confirmation", () => {
    const picked = pickOption([tone], initialAsk([tone]), 1)
    expect(canAdvance([tone], picked)).toBe(true)
    expect(primaryAction([tone], picked).answers).toEqual({ tone: "Festivo" })
  })

  it("a multiple question toggles options in selection order", () => {
    let state = initialAsk([networks])
    state = pickOption([networks], state, 2)
    state = pickOption([networks], state, 0)
    expect(primaryAction([networks], state).answers).toEqual({ networks: ["TikTok", "Instagram"] })
    state = pickOption([networks], state, 2)
    expect(primaryAction([networks], state).answers).toEqual({ networks: ["Instagram"] })
  })

  it("typing clears the options and choosing an option clears the typed answer", () => {
    const picked = pickOption([tone], initialAsk([tone]), 0)
    const typed = typeOther([tone], picked, "  Mexicano ")
    expect(isOptionSelected(tone, typed.drafts.tone, 0)).toBe(false)
    expect(primaryAction([tone], typed).answers).toEqual({ tone: "Mexicano" })
    const again = pickOption([tone], typed, 2)
    expect(again.drafts.tone?.customAnswer).toBe("")
    expect(primaryAction([tone], again).answers).toEqual({ tone: "Sobrio" })
  })

  it("a blank typed answer is not an answer", () => {
    expect(canAdvance([tone], typeOther([tone], initialAsk([tone]), "   "))).toBe(false)
  })

  it("initialAnswer preloads the field and is respected even when blank", () => {
    const preset: UserQuestion = { ...tone, initialAnswer: "Cercano" }
    const state = initialAsk([preset])
    expect(state.drafts.tone?.customAnswer).toBe("Cercano")
    expect(primaryAction([preset], state).answers).toEqual({ tone: "Cercano" })
    const blank: UserQuestion = { ...tone, initialAnswer: " " }
    expect(primaryAction([blank], initialAsk([blank])).answers).toEqual({ tone: " " })
  })

  it("allowCustomAnswer=false ignores typed text", () => {
    const closed: UserQuestion = { ...tone, allowCustomAnswer: false }
    const typed = typeOther([closed], initialAsk([closed]), "Otro")
    expect(canAdvance([closed], typed)).toBe(false)
  })
})

describe("navigation", () => {
  const questions = [tone, networks]

  it("labels the primary button by step", () => {
    expect(primaryLabel([tone], initialAsk([tone]))).toBe("Enviar respuesta")
    expect(primaryLabel(questions, initialAsk(questions))).toBe("Siguiente")
    expect(primaryLabel(questions, { ...initialAsk(questions), step: 1 })).toBe("Enviar respuestas")
  })

  it("Siguiente moves on without sending and the last step sends everything", () => {
    let state = pickOption(questions, initialAsk(questions), 0)
    const moved = primaryAction(questions, state)
    expect(moved.answers).toBeNull()
    expect(moved.state.step).toBe(1)
    state = pickOption(questions, moved.state, 1)
    expect(primaryAction(questions, state).answers).toEqual({
      tone: "Cálido",
      networks: ["Facebook"],
    })
  })

  it("Siguiente needs the current question to be answerable", () => {
    const state = initialAsk(questions)
    expect(primaryAction(questions, state)).toEqual({ state, answers: null })
  })

  it("the previous step keeps what was answered", () => {
    let state = pickOption(questions, initialAsk(questions), 1)
    state = primaryAction(questions, state).state
    state = pickOption(questions, state, 2)
    const back = goBack(state)
    expect(back.step).toBe(0)
    expect(isOptionSelected(tone, back.drafts.tone, 1)).toBe(true)
    expect(isOptionSelected(networks, back.drafts.networks, 2)).toBe(true)
    expect(goBack(initialAsk(questions)).step).toBe(0)
    expect(currentQuestion(questions, back)).toBe(tone)
  })
})

describe("digit keys", () => {
  const key = (fields: Partial<KeyboardEvent>) => ({
    key: "2",
    code: "Digit2",
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...fields,
  })

  it("picks with a digit outside a text field and with Alt inside one", () => {
    expect(pressedDigit(key({}), false)).toBe(2)
    expect(pressedDigit(key({ code: "Numpad2" }), false)).toBe(2)
    expect(pressedDigit(key({ altKey: true, key: "™" }), true)).toBe(2)
  })

  it("lets the person type digits, symbols and shortcuts", () => {
    expect(pressedDigit(key({}), true)).toBeNull()
    expect(pressedDigit(key({ altKey: true, ctrlKey: true, key: "@" }), true)).toBeNull()
    expect(pressedDigit(key({ ctrlKey: true }), false)).toBeNull()
    expect(pressedDigit(key({ key: "0", code: "Digit0" }), false)).toBeNull()
    expect(pressedDigit(key({ key: "a", code: "KeyA" }), false)).toBeNull()
  })
})
