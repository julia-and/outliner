// Mark ORDER, which is DOM nesting order, which is what makes a code chip
// inside a coloured run both visible and correctly shaded. Nothing else in the
// suite would notice it changing, and "tidying" the marks object is exactly the
// kind of edit that would.

import { describe, it, expect } from "vitest"
import { DOMSerializer } from "@milkdown/prose/model"
import { titleSchema } from "./titleSchema"

const mark = (name: string, attrs?: Record<string, unknown>) =>
  titleSchema.marks[name]!.create(attrs)

/** The rendered DOM for one run of text carrying `marks`. */
function render(marks: ReturnType<typeof mark>[]): HTMLElement {
  const host = document.createElement("div")
  host.appendChild(
    DOMSerializer.fromSchema(titleSchema).serializeFragment(
      titleSchema.node("title", null, [titleSchema.text("x", marks)]).content,
    ),
  )
  return host
}

describe("titleSchema mark order", () => {
  it("renders code INSIDE the colour marks, not around them", () => {
    // Both halves of why: outside, the background paints over the chip, and
    // <code> cannot see the --local-* properties because the element
    // publishing them is its own child.
    const host = render([
      mark("code"),
      mark("color", { value: "var(--color-green)" }),
      mark("backgroundColor", { value: "var(--preset-dark)" }),
    ])

    const code = host.querySelector("code")!
    expect(code).not.toBeNull()
    expect(code.querySelector("span[style]")).toBeNull()
    expect(code.closest("span[style*='background-color']")).not.toBeNull()
    expect(code.textContent).toBe("x")
  })

  it("publishes what each colour mark painted, for nested links and chips", () => {
    // Read back through the DOM, which normalises the declaration spacing —
    // so these compare on the parsed properties, not on the string the mark
    // happened to build.
    const declared = (marks: ReturnType<typeof mark>[]) =>
      render(marks).querySelector("span")!.style

    const bg = declared([mark("backgroundColor", { value: "var(--color-blue)" })])
    expect(bg.getPropertyValue("background-color")).toBe("var(--color-blue)")
    expect(bg.getPropertyValue("--local-bg")).toBe("var(--color-blue)")

    const fg = declared([mark("color", { value: "var(--color-blue)" })])
    expect(fg.getPropertyValue("color")).toBe("var(--color-blue)")
    expect(fg.getPropertyValue("--local-fg")).toBe("var(--color-blue)")
    // Without this a link on a tinted run keeps the theme's fixed blue.
    expect(fg.getPropertyValue("--local-mix")).not.toBe("")
  })

  it("still puts the code font inside a font-family mark, so it wins", () => {
    const host = render([
      mark("code"),
      mark("fontFamily", { value: "serif" }),
    ])
    expect(host.querySelector("code")!.closest("span[style*='font-family']"))
      .not.toBeNull()
  })
})
