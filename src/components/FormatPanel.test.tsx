import { describe, it, expect, vi } from "vitest"
import userEvent from "@testing-library/user-event"
import { screen } from "@testing-library/react"
import { renderWithI18n } from "../testUtils"
import { FormatPanel } from "./FormatPanel"
import { MarkAttributes, NodeStyle } from "../types"

const baseProps = {
  nodeStyle: {} as NodeStyle,
  hasChildren: true,
  onToggle: vi.fn(),
  onClearFormat: vi.fn(),
  onSetColor: vi.fn(),
  onSetBackground: vi.fn(),
  onSetFontFamily: vi.fn(),
  onApplyPreset: vi.fn(),
}

describe("FormatPanel", () => {
  it("calls onToggle with recursive=false on a plain click", async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    renderWithI18n(<FormatPanel {...baseProps} onToggle={onToggle} />)

    await user.click(screen.getByRole("button", { name: "Bold" }))

    expect(onToggle).toHaveBeenCalledExactlyOnceWith("bold", false)
  })

  it("calls onToggle with recursive=true on Shift+click", async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    renderWithI18n(<FormatPanel {...baseProps} onToggle={onToggle} />)

    await user.keyboard("{Shift>}")
    await user.click(screen.getByRole("button", { name: "Italic" }))
    await user.keyboard("{/Shift}")

    expect(onToggle).toHaveBeenCalledExactlyOnceWith("italic", true)
  })

  it("lights the buttons from the row style when nothing is selected", () => {
    renderWithI18n(
      <FormatPanel {...baseProps} nodeStyle={{ bold: true } as NodeStyle} />,
    )

    expect(screen.getByRole("button", { name: "Bold" }).className).toMatch(
      /active/,
    )
    expect(
      screen.getByRole("button", { name: "Italic" }).className,
    ).not.toMatch(/active/)
  })

  it("lights the buttons from the selection, not the row, when a range is live", () => {
    renderWithI18n(
      <FormatPanel
        {...baseProps}
        nodeStyle={{ bold: true } as NodeStyle}
        selectionAttributes={{ italic: true } as MarkAttributes}
      />,
    )

    // The selection is not bold even though the row is: an explicit
    // `bold: false` mark, or simply no bold mark, wins over the row style.
    expect(screen.getByRole("button", { name: "Bold" }).className).not.toMatch(
      /active/,
    )
    expect(screen.getByRole("button", { name: "Italic" }).className).toMatch(
      /active/,
    )
  })

  it("disables the range-only actions until there is a selection", () => {
    renderWithI18n(<FormatPanel {...baseProps} />)

    const code = screen.getByRole("button", { name: "Inline code" })
    const serif = screen.getByRole("button", { name: "Serif" })
    expect((code as HTMLButtonElement).disabled).toBe(true)
    expect((serif as HTMLButtonElement).disabled).toBe(true)
  })

  it("enables inline code for a selection and reports the toggle", async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    renderWithI18n(
      <FormatPanel
        {...baseProps}
        onToggle={onToggle}
        selectionAttributes={{}}
      />,
    )

    await user.click(screen.getByRole("button", { name: "Inline code" }))

    expect(onToggle).toHaveBeenCalledExactlyOnceWith("code", false)
  })

  it("applies a font family to the selection and clears it on a second click", async () => {
    const user = userEvent.setup()
    const onSetFontFamily = vi.fn()
    const { rerender } = renderWithI18n(
      <FormatPanel
        {...baseProps}
        onSetFontFamily={onSetFontFamily}
        selectionAttributes={{}}
      />,
    )

    await user.click(screen.getByRole("button", { name: "Monospace" }))
    expect(onSetFontFamily).toHaveBeenCalledExactlyOnceWith("mono")

    onSetFontFamily.mockClear()
    rerender(
      <FormatPanel
        {...baseProps}
        onSetFontFamily={onSetFontFamily}
        selectionAttributes={{ fontFamily: "mono" }}
      />,
    )
    await user.click(screen.getByRole("button", { name: "Monospace" }))
    expect(onSetFontFamily).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it("toggles a color off when the selection already carries it", async () => {
    const user = userEvent.setup()
    const onSetColor = vi.fn()
    renderWithI18n(
      <FormatPanel
        {...baseProps}
        onSetColor={onSetColor}
        selectionAttributes={{ color: "var(--color-blue)" }}
      />,
    )

    await user.click(screen.getByRole("button", { name: "Text color: Blue" }))

    expect(onSetColor).toHaveBeenCalledExactlyOnceWith(undefined, false)
  })

  it("keeps focus in the title input when a format button is pressed", async () => {
    const user = userEvent.setup()
    renderWithI18n(
      <>
        <input aria-label="title" />
        <FormatPanel {...baseProps} />
      </>,
    )
    const input = screen.getByRole("textbox", { name: "title" })
    input.focus()

    await user.click(screen.getByRole("button", { name: "Bold" }))

    expect(document.activeElement).toBe(input)
  })

  it("passes the recursive flag through Clear all", async () => {
    const user = userEvent.setup()
    const onClearFormat = vi.fn()
    renderWithI18n(<FormatPanel {...baseProps} onClearFormat={onClearFormat} />)

    await user.keyboard("{Shift>}")
    await user.click(screen.getByRole("button", { name: "Clear all" }))
    await user.keyboard("{/Shift}")

    expect(onClearFormat).toHaveBeenCalledExactlyOnceWith(true)
  })
})
