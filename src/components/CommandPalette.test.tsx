import { describe, it, expect, vi, beforeEach } from "vitest"
import { createRef } from "react"
import { screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithI18n } from "../testUtils"
import type { NodeRecord } from "../types"

// The palette reaches Dexie only through these four; mocking the barrel keeps
// IndexedDB (and dexie-cloud) out of the test.
const mocks = vi.hoisted(() => ({
  createOutline: vi.fn(),
  importDocxAsOutline: vi.fn(),
  renameOutline: vi.fn(() => Promise.resolve()),
  toggleDarkMode: vi.fn(),
  getAncestors: vi.fn(() => [] as { id: string; title: string }[]),
}))

vi.mock("../store", () => ({ ...mocks, db: {} }))

vi.mock("dexie-react-hooks", () => ({
  useLiveQuery: () => [
    { id: "o1", name: "Work", createdAt: 1 },
    { id: "o2", name: "Recipes", createdAt: 2 },
  ],
}))

// jsdom implements no scrollIntoView; the palette keeps the highlighted row in
// view with it on every selection change.
Element.prototype.scrollIntoView = vi.fn()

// The value import has to stay dynamic so the mocks above are installed first;
// the type import is erased, so it is safe as a static one.
import type { OutlineSearchApi } from "./CommandPalette"
const { CommandPalette } = await import("./CommandPalette")

const node = (title: string): NodeRecord =>
  ({ title, parentId: null, order: 0, collapsed: false, style: {}, data: {}, createdAt: 0, modifiedAt: 0 }) as NodeRecord

const jumpTo = vi.fn()

const renderPalette = (activeOutlineId: string | null = "o1") => {
  const searchApiRef = createRef<OutlineSearchApi | null>() as React.RefObject<OutlineSearchApi | null>
  searchApiRef.current = {
    nodeMap: new Map([
      ["n1", node("Quarterly budget")],
      // Deliberately a node that the pane's filter box could never surface,
      // standing in for one inside a collapsed subtree.
      ["n2", node("Budget archive")],
      ["n3", node("Unrelated")],
    ]),
    jumpTo,
  }
  return renderWithI18n(
    <CommandPalette
      onSelectOutline={vi.fn()}
      activeOutlineId={activeOutlineId}
      searchApiRef={searchApiRef}
    />,
  )
}

// The palette focuses its input inside a requestAnimationFrame, so typing has
// to go through the element rather than assuming focus has already landed.
const openPalette = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.keyboard("{Control>}k{/Control}")
  return screen.findByRole("textbox")
}

describe("CommandPalette", () => {
  beforeEach(() => vi.clearAllMocks())

  it("lists matching nodes from the current outline, best match first", async () => {
    const user = userEvent.setup()
    renderPalette()
    const input = await openPalette(user)

    await user.type(input, "budget")

    const options = screen.getAllByRole("option").map((o) => o.textContent)
    // "Budget archive" matches at index 0, "Quarterly budget" at 10.
    expect(options[0]).toContain("Budget archive")
    expect(options[1]).toContain("Quarterly budget")
    expect(options.join(" ")).not.toContain("Unrelated")
  })

  it("jumps to the first node result on Enter", async () => {
    const user = userEvent.setup()
    renderPalette()
    const input = await openPalette(user)

    await user.type(input, "quarterly{Enter}")

    expect(jumpTo).toHaveBeenCalledExactlyOnceWith("n1")
  })

  it("shows the ancestor path under a node result", async () => {
    mocks.getAncestors.mockReturnValue([
      { id: "p1", title: "Finance" },
      { id: "p2", title: "2026" },
    ])
    const user = userEvent.setup()
    renderPalette()
    const input = await openPalette(user)

    await user.type(input, "quarterly")

    expect(screen.getAllByText("Finance › 2026").length).toBeGreaterThan(0)
  })

  it("renames the current outline through the rename step", async () => {
    const user = userEvent.setup()
    renderPalette()
    const input = await openPalette(user)

    await user.click(screen.getByRole("option", { name: /Rename outline/ }))
    // The list is replaced by the rename prompt, so nothing is selectable now.
    expect(screen.queryAllByRole("option")).toHaveLength(0)
    expect((input as HTMLInputElement).value).toBe("Work")

    await user.clear(input)
    await user.type(input, "Personal{Enter}")

    expect(mocks.renameOutline).toHaveBeenCalledExactlyOnceWith("o1", "Personal")
  })

  it("does not rename on an empty name", async () => {
    const user = userEvent.setup()
    renderPalette()
    const input = await openPalette(user)

    await user.click(screen.getByRole("option", { name: /Rename outline/ }))
    await user.clear(input)
    await user.type(input, "{Enter}")

    expect(mocks.renameOutline).not.toHaveBeenCalled()
  })

  it("offers no rename action when no outline is active", async () => {
    const user = userEvent.setup()
    renderPalette(null)
    await openPalette(user)

    expect(screen.queryByRole("option", { name: /Rename outline/ })).toBeNull()
  })
})
