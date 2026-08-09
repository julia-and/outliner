import { describe, it, expect } from "vitest"
import { localColorVars, LOCAL_TINT_MIX } from "./palette"

describe("localColorVars", () => {
  it("publishes nothing when the run has no colours of its own", () => {
    // Not "publishes the defaults": an untinted run must inherit whatever
    // encloses it, and `--local-mix: 0%` from :root is what keeps an ordinary
    // link at the theme's own link colour.
    expect(localColorVars(undefined, undefined)).toEqual({})
  })

  it("omits the colour it was not given rather than defaulting it", () => {
    // The whole reason: a segment that sets only a text colour inside a
    // green row must keep inheriting the row's --local-bg. Writing
    // `var(--bg-primary)` here would make it claim the page background.
    expect(localColorVars("var(--color-red)", undefined)).toEqual({
      "--local-fg": "var(--color-red)",
      "--local-mix": LOCAL_TINT_MIX,
    })
    expect(localColorVars(undefined, "var(--color-blue)")).toEqual({
      "--local-bg": "var(--color-blue)",
      "--local-mix": LOCAL_TINT_MIX,
    })
  })

  it("arms the tint as soon as either colour is set", () => {
    expect(localColorVars("var(--color-white)", "var(--color-black)")).toEqual({
      "--local-fg": "var(--color-white)",
      "--local-bg": "var(--color-black)",
      "--local-mix": LOCAL_TINT_MIX,
    })
  })
})
