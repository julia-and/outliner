import { describe, it, expect, vi, beforeEach } from "vitest"
import { screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithI18n } from "../testUtils"

// The layout only needs its uiState getters/setters and the two cloud
// observables; mocking the barrel keeps Dexie (and IndexedDB) out of the test.
const mocks = vi.hoisted(() => ({
  getPanelLayout: vi.fn<() => Record<string, number> | null>(() => null),
  setPanelLayout: vi.fn(),
  getLayoutDirection: vi.fn<() => "horizontal" | "vertical">(() => "horizontal"),
  setLayoutDirection: vi.fn(),
  getOutlineOnly: vi.fn<() => boolean>(() => false),
  setOutlineOnly: vi.fn(),
  getDarkMode: vi.fn<() => boolean>(() => false),
  toggleDarkMode: vi.fn(),
}))

vi.mock("../store", () => ({
  ...mocks,
  db: {
    cloud: {
      syncState: { subscribe: () => ({ unsubscribe: () => {} }) },
      currentUser: { subscribe: () => ({ unsubscribe: () => {} }) },
    },
  },
}))

// react-resizable-panels observes its group element; jsdom ships no
// ResizeObserver.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)
vi.stubGlobal("__COMMIT_HASH__", "test")

const { SplitLayout } = await import("./SplitLayout")

const panes = { left: <div>OUTLINE</div>, right: <div>NOTE</div> }

const openLayoutMenu = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Settings" }))

describe("SplitLayout outline-only mode", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getOutlineOnly.mockReturnValue(false)
    mocks.getLayoutDirection.mockReturnValue("horizontal")
  })

  it("renders both panes in split mode", () => {
    renderWithI18n(<SplitLayout {...panes} />)

    expect(screen.queryByText("OUTLINE")).not.toBeNull()
    expect(screen.queryByText("NOTE")).not.toBeNull()
  })

  it("hides the note pane when outline-only is the stored mode", () => {
    mocks.getOutlineOnly.mockReturnValue(true)

    renderWithI18n(<SplitLayout {...panes} />)

    expect(screen.queryByText("OUTLINE")).not.toBeNull()
    expect(screen.queryByText("NOTE")).toBeNull()
  })

  // The three segments are one 3-way control, so the stored direction must not
  // keep showing as active while the note pane is hidden.
  it("marks exactly one layout segment active in each mode", async () => {
    const user = userEvent.setup()
    renderWithI18n(<SplitLayout {...panes} />)
    await openLayoutMenu(user)

    const pressed = () =>
      screen
        .getAllByRole("button", { pressed: true })
        .map((b) => b.getAttribute("title"))

    expect(pressed()).toEqual(["Side by side"])

    await user.click(screen.getByRole("button", { name: "Outline only" }))
    expect(pressed()).toEqual(["Outline only"])

    await user.click(screen.getByRole("button", { name: "Stacked" }))
    expect(pressed()).toEqual(["Stacked"])
  })

  it("enters outline-only from the layout control and persists it", async () => {
    const user = userEvent.setup()
    renderWithI18n(<SplitLayout {...panes} />)

    await openLayoutMenu(user)
    await user.click(screen.getByRole("button", { name: "Outline only" }))

    expect(mocks.setOutlineOnly).toHaveBeenCalledWith(true)
    expect(screen.queryByText("NOTE")).toBeNull()
  })

  it("leaves outline-only when a split direction is picked", async () => {
    mocks.getOutlineOnly.mockReturnValue(true)
    const user = userEvent.setup()
    renderWithI18n(<SplitLayout {...panes} />)

    await openLayoutMenu(user)
    await user.click(screen.getByRole("button", { name: "Stacked" }))

    expect(mocks.setLayoutDirection).toHaveBeenCalledWith("vertical")
    expect(mocks.setOutlineOnly).toHaveBeenCalledWith(false)
    expect(screen.queryByText("NOTE")).not.toBeNull()
  })
})
