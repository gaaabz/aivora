import { createElement, isValidElement, type ReactElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { Button } from "../src/components/ui/button"
import { NavRail } from "../src/layout/nav-rail"
import { VIEWS } from "../src/layout/views"

const state = vi.hoisted(() => ({ view: "chat" as string, setView: vi.fn() }))

vi.mock("../src/layout/view-context", () => ({
  useActiveView: () => ({ view: state.view, setView: state.setView }),
}))

type ButtonElement = ReactElement<{
  readonly "aria-label"?: string
  readonly "aria-current"?: string
  readonly onClick?: () => void
}>

function buttons(node: ReactNode, found: ButtonElement[] = []): ButtonElement[] {
  if (Array.isArray(node)) {
    for (const child of node) buttons(child, found)
    return found
  }
  if (!isValidElement<{ readonly children?: ReactNode }>(node)) return found
  if (node.type === Button) found.push(node as ButtonElement)
  buttons(node.props.children, found)
  return found
}

function railButtons(): ButtonElement[] {
  return buttons(NavRail())
}

function byLabel(label: string): ButtonElement {
  const match = railButtons().find((button) => button.props["aria-label"] === label)
  if (match === undefined) throw new Error(`no button labelled ${label}`)
  return match
}

beforeEach(() => {
  state.view = "chat"
  state.setView.mockReset()
})

describe("NavRail", () => {
  it("renders every destination and Ajustes with an aria-label", () => {
    const labels = railButtons().map((button) => button.props["aria-label"])
    expect(labels).toEqual([...VIEWS.map((view) => view.label), "Ajustes"])
    const html = renderToStaticMarkup(createElement(NavRail))
    for (const label of labels) expect(html).toContain(`aria-label="${label}"`)
    expect(html).not.toContain('data-slot="avatar"')
  })

  it("switches the active view from each destination button", () => {
    for (const view of VIEWS) {
      state.setView.mockClear()
      byLabel(view.label).props.onClick?.()
      expect(state.setView).toHaveBeenCalledTimes(1)
      expect(state.setView).toHaveBeenCalledWith(view.id)
    }
  })

  it("marks only the active destination with aria-current", () => {
    for (const active of VIEWS) {
      state.view = active.id
      const current = railButtons()
        .filter((button) => button.props["aria-current"] === "page")
        .map((button) => button.props["aria-label"])
      expect(current).toEqual([active.label])
      const html = renderToStaticMarkup(createElement(NavRail))
      expect(html.match(/before:bg-brand/g)).toHaveLength(1)
    }
  })

  it("puts Ajustes under a line at the height of the sidebar footer", () => {
    const html = renderToStaticMarkup(createElement(NavRail))
    expect(html).toMatch(/<nav[^>]*class="(?![^"]*\b(?:py|pb)-)[^"]*"/)
    const footer = html.slice(html.indexOf('data-slot-name="rail-footer"'))
    const line = footer.indexOf('data-slot="separator"')
    expect(line).toBeGreaterThan(-1)
    expect(footer.slice(line)).toMatch(/^[^>]*><\/div><div class="flex h-12 items-center">/)
  })

  it("keeps Ajustes inert until the settings issue", () => {
    const settings = byLabel("Ajustes")
    expect(settings.props.onClick).toBeUndefined()
    expect(settings.props["aria-current"]).toBeUndefined()
  })
})
