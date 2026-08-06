import { describe, it, expect, beforeEach, vi } from "vitest"
import type { EditorView } from "@milkdown/prose/view"
import {
  getTitleView,
  notifyTitleViewChanged,
  registerTitleView,
  subscribeTitleView,
  titleViewVersion,
  unregisterTitleView,
} from "./titleViewRegistry"

// The registry only ever inspects `isDestroyed`, so a stub is the whole view.
const fakeView = (isDestroyed = false) =>
  ({ isDestroyed }) as unknown as EditorView

describe("titleViewRegistry", () => {
  beforeEach(() => {
    const stale = getTitleView("a") ?? getTitleView("b")
    if (stale) unregisterTitleView(stale)
  })

  it("hands back the view registered for that node id and no other", () => {
    const view = fakeView()
    registerTitleView("a", view)

    expect(getTitleView("a")).toBe(view)
    expect(getTitleView("b")).toBeNull()
    expect(getTitleView(null)).toBeNull()
  })

  it("treats a destroyed view as absent", () => {
    // The virtualizer destroys the active row's editor on scroll. A format
    // action arriving after that must be a no-op, not a crash — dispatching
    // into a destroyed view throws.
    const view = fakeView(true)
    registerTitleView("a", view)

    expect(getTitleView("a")).toBeNull()
  })

  it("ignores a late cleanup that would unregister a newer view", () => {
    const old = fakeView()
    const fresh = fakeView()
    registerTitleView("a", old)
    registerTitleView("a", fresh)

    unregisterTitleView(old)

    expect(getTitleView("a")).toBe(fresh)
  })

  it("notifies subscribers on register, unregister and explicit change", () => {
    const listener = vi.fn()
    const unsubscribe = subscribeTitleView(listener)
    const view = fakeView()

    registerTitleView("a", view)
    notifyTitleViewChanged()
    unregisterTitleView(view)

    expect(listener).toHaveBeenCalledTimes(3)
    unsubscribe()
    const before = titleViewVersion()
    registerTitleView("a", view)
    expect(listener).toHaveBeenCalledTimes(3)
    expect(titleViewVersion()).toBeGreaterThan(before)
  })
})
