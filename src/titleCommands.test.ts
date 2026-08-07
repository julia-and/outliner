import { describe, it, expect } from "vitest"
import { EditorState, TextSelection, type Command } from "@milkdown/prose/state"
import type { Mark } from "@milkdown/prose/model"
import type { EditorView } from "@milkdown/prose/view"
import { titleSchema } from "./titleSchema"
import {
  attributesOfMarks,
  clearTitleMarksInSelection,
  overWholeTitle,
  runTitleCommand,
  setTitleValueMarks,
  titleMarksAt,
  titleSelectionAttributes,
  toggleTitleMark,
} from "./titleCommands"
import { NodeStyle } from "./types"
import { PRESETS } from "./utils/palette"

// doc(0) -> the title block starts at 0, so its text starts at position 1.
function stateOf(runs: { text: string; marks?: Mark[] }[]): EditorState {
  const content = runs.map((run) => titleSchema.text(run.text, run.marks ?? []))
  const doc = titleSchema.node("doc", null, [
    titleSchema.node("title", null, content),
  ])
  return EditorState.create({ doc, schema: titleSchema })
}

function select(state: EditorState, from: number, to = from): EditorState {
  return state.apply(
    state.tr.setSelection(TextSelection.create(state.doc, from, to)),
  )
}

// A command may dispatch more than once (see applyMarkChange's two-step
// write), so the applies have to chain.
function run(state: EditorState, command: Command): EditorState {
  let next = state
  command(state, (tr) => {
    next = next.apply(tr)
  })
  return next
}

// The panel only reaches a view through `state` and `isDestroyed`.
const asView = (state: EditorState, isDestroyed = false) =>
  ({ state, isDestroyed }) as unknown as EditorView

const mark = (name: string, attrs?: Record<string, unknown>) =>
  titleSchema.marks[name]!.create(attrs)

const hasMark = (state: EditorState, name: string, from: number, to: number) =>
  state.doc.rangeHasMark(from, to, titleSchema.marks[name]!)

describe("titleMarksAt", () => {
  it("reports only what covers the whole selection", () => {
    // "hel" is bold, "lo" is not. Bolding this selection must bold all of it,
    // so the button has to read "off" — not "on, because half of it is".
    const state = select(
      stateOf([{ text: "hel", marks: [mark("bold")] }, { text: "lo" }]),
      1,
      6,
    )

    expect(attributesOfMarks(titleMarksAt(state))).toEqual({})
  })

  it("reports a mark that does cover the whole selection", () => {
    const state = select(
      stateOf([
        { text: "hel", marks: [mark("bold")] },
        { text: "lo", marks: [mark("bold"), mark("italic")] },
      ]),
      1,
      6,
    )

    expect(attributesOfMarks(titleMarksAt(state))).toEqual({ bold: true })
  })

  it("maps the negations back to an explicit false", () => {
    const state = select(
      stateOf([{ text: "hello", marks: [mark("notBold")] }]),
      1,
      6,
    )

    expect(attributesOfMarks(titleMarksAt(state))).toEqual({ bold: false })
  })
})

describe("toggleTitleMark", () => {
  it("marks the selected range and leaves the rest alone", () => {
    const state = select(stateOf([{ text: "hello world" }]), 1, 6)

    const next = run(state, toggleTitleMark("bold"))

    expect(hasMark(next, "bold", 1, 6)).toBe(true)
    expect(hasMark(next, "bold", 6, 12)).toBe(false)
  })

  it("arms storedMarks at a collapsed caret instead of formatting the row", () => {
    // The whole reason for the branch: B with no selection has to apply to
    // what gets typed next, not to the node's style.
    const state = select(stateOf([{ text: "hello" }]), 3)

    const next = run(state, toggleTitleMark("bold"))

    expect(next.storedMarks?.map((m) => m.type.name)).toEqual(["bold"])
    expect(next.doc.textBetween(1, 6)).toBe("hello")
    expect(hasMark(next, "bold", 1, 6)).toBe(false)
    // And the button stays lit while the mark is still only pending.
    expect(titleSelectionAttributes(asView(next))).toEqual({ bold: true })
  })

  it("turns a mark off again over a plain row by removing it outright", () => {
    const state = select(
      stateOf([{ text: "hello", marks: [mark("bold")] }]),
      1,
      6,
    )

    const next = run(state, toggleTitleMark("bold"))

    expect(hasMark(next, "bold", 1, 6)).toBe(false)
    expect(hasMark(next, "notBold", 1, 6)).toBe(false)
  })

  it("writes the explicit negation when the row style is what makes it bold", () => {
    // Nothing is marked: the text is bold because the row is. Removing a mark
    // that isn't there would be a no-op, so "off" has to be a real declaration.
    const state = select(stateOf([{ text: "hello" }]), 1, 6)

    const next = run(state, toggleTitleMark("bold", true))

    expect(hasMark(next, "notBold", 1, 6)).toBe(true)
    expect(hasMark(next, "bold", 1, 6)).toBe(false)
  })

  it("never leaves a range carrying both a mark and its negation", () => {
    const state = select(
      stateOf([{ text: "hello", marks: [mark("notBold")] }]),
      1,
      6,
    )

    const next = run(state, toggleTitleMark("bold", true))

    expect(hasMark(next, "bold", 1, 6)).toBe(true)
    expect(hasMark(next, "notBold", 1, 6)).toBe(false)
  })

  it("bolds a half-bold selection rather than un-bolding the bold half", () => {
    const state = select(
      stateOf([{ text: "hel", marks: [mark("bold")] }, { text: "lo" }]),
      1,
      6,
    )

    const next = run(state, toggleTitleMark("bold"))

    expect(hasMark(next, "bold", 1, 6)).toBe(true)
  })

  it("toggles code, which has no row-level form", () => {
    const state = select(stateOf([{ text: "hello" }]), 1, 6)

    const next = run(state, toggleTitleMark("code"))

    expect(hasMark(next, "code", 1, 6)).toBe(true)
  })

  it("swaps a mark for its negation in TWO transactions", () => {
    // Not stylistic, and the reason this is pinned: y-prosemirror's
    // `equalYTextPText` asks `equalAttrs({}, undefined)`, which is true, so one
    // attribute-less mark replaced by another over an identical run reads as
    // "unchanged" and never reaches the Y.XmlFragment. Each half changes the
    // mark *count*, which the comparison does notice.
    const state = select(
      stateOf([{ text: "hello", marks: [mark("bold")] }]),
      1,
      6,
    )

    const dispatched: EditorState[] = []
    let next = state
    toggleTitleMark("bold", true)(state, (tr) => {
      next = next.apply(tr)
      dispatched.push(next)
    })

    expect(dispatched).toHaveLength(2)
    expect(hasMark(dispatched[0]!, "bold", 1, 6)).toBe(false)
    expect(hasMark(dispatched[0]!, "notBold", 1, 6)).toBe(false)
    expect(hasMark(dispatched[1]!, "notBold", 1, 6)).toBe(true)
  })

  it("dispatches once when there is nothing to remove", () => {
    const state = select(stateOf([{ text: "hello" }]), 1, 6)

    let count = 0
    toggleTitleMark("bold")(state, () => {
      count += 1
    })

    expect(count).toBe(1)
  })
})

describe("setTitleValueMarks", () => {
  it("applies both preset colours to the selection in one transaction", () => {
    // The presets' `var(--preset-*)` tokens are not COLOR_PALETTE members, so
    // this is the range behaviour that used to be silently downgraded to the
    // whole row.
    const preset = PRESETS[0]!
    const state = select(stateOf([{ text: "hello" }]), 1, 6)

    const next = run(
      state,
      setTitleValueMarks({
        color: preset.color,
        backgroundColor: preset.backgroundColor,
      }),
    )

    expect(attributesOfMarks(titleMarksAt(next))).toEqual({
      color: preset.color,
      backgroundColor: preset.backgroundColor,
    })
  })

  it("replaces an existing value rather than stacking a second one", () => {
    const state = select(
      stateOf([
        {
          text: "hello",
          marks: [mark("color", { value: "var(--color-red)" })],
        },
      ]),
      1,
      6,
    )

    const next = run(state, setTitleValueMarks({ color: "var(--color-blue)" }))

    expect(attributesOfMarks(titleMarksAt(next))).toEqual({
      color: "var(--color-blue)",
    })
  })

  it("clears the value mark when given undefined", () => {
    const state = select(
      stateOf([
        { text: "hello", marks: [mark("fontFamily", { value: "mono" })] },
      ]),
      1,
      6,
    )

    const next = run(state, setTitleValueMarks({ fontFamily: undefined }))

    expect(attributesOfMarks(titleMarksAt(next))).toEqual({})
  })

  it("arms a value mark at a collapsed caret too", () => {
    const state = select(stateOf([{ text: "hello" }]), 3)

    const next = run(state, setTitleValueMarks({ color: "var(--color-blue)" }))

    expect(next.storedMarks?.map((m) => m.attrs.value)).toEqual([
      "var(--color-blue)",
    ])
  })
})

describe("clearTitleMarksInSelection", () => {
  it("strips every kind of mark over the range and nothing outside it", () => {
    const state = select(
      stateOf([
        {
          text: "hello",
          marks: [
            mark("bold"),
            mark("italic"),
            mark("strikethrough"),
            mark("code"),
            mark("color", { value: "var(--color-red)" }),
            mark("backgroundColor", { value: "var(--color-yellow)" }),
            mark("fontFamily", { value: "mono" }),
          ],
        },
        { text: " world", marks: [mark("bold")] },
      ]),
      1,
      6,
    )

    const next = run(state, clearTitleMarksInSelection())

    expect(attributesOfMarks(titleMarksAt(select(next, 1, 6)))).toEqual({})
    expect(hasMark(next, "bold", 6, 12)).toBe(true)
  })

  it("removes the negations too, or the row style stays overridden", () => {
    // "Clear formatting" on a word inside a bold row has to give the word back
    // to the row. A surviving notBold would leave it un-bolded forever.
    const state = select(
      stateOf([{ text: "hello", marks: [mark("notBold")] }]),
      1,
      6,
    )

    const next = run(state, clearTitleMarksInSelection())

    expect(hasMark(next, "notBold", 1, 6)).toBe(false)
    expect(attributesOfMarks(titleMarksAt(select(next, 1, 6)))).toEqual({})
  })

  it("dispatches exactly once, so it is one undo step", () => {
    // applyMarkChange's second step builds no steps for a pure removal and
    // bails before dispatching. Two would still be one undo step inside the
    // 500ms capture window, but only by accident.
    const state = select(
      stateOf([{ text: "hello", marks: [mark("bold")] }]),
      1,
      6,
    )

    let count = 0
    clearTitleMarksInSelection()(state, () => {
      count += 1
    })

    expect(count).toBe(1)
  })

  it("declines a collapsed caret rather than arming an erase", () => {
    const state = select(stateOf([{ text: "hello", marks: [mark("bold")] }]), 3)

    let count = 0
    expect(
      clearTitleMarksInSelection()(state, () => {
        count += 1
      }),
    ).toBe(false)
    expect(count).toBe(0)
  })
})

describe("runTitleCommand", () => {
  it("is a no-op on a destroyed view rather than a crash", () => {
    // The virtualizer destroys the active row's editor on scroll, and a click
    // on the still-open panel arrives after that.
    const state = select(stateOf([{ text: "hello" }]), 1, 6)

    expect(runTitleCommand(null, toggleTitleMark("bold"))).toBe(false)
    expect(runTitleCommand(asView(state, true), toggleTitleMark("bold"))).toBe(
      false,
    )
  })
})

describe("titleSelectionAttributes", () => {
  it("is undefined without a view, which is what puts the panel on the row layer", () => {
    expect(titleSelectionAttributes(null, { bold: true })).toBeUndefined()
  })

  it("is undefined for a destroyed view", () => {
    const state = select(stateOf([{ text: "hello" }]), 1, 6)

    expect(titleSelectionAttributes(asView(state, true))).toBeUndefined()
  })

  it("lets the selection's marks win over the row style", () => {
    const style: NodeStyle = { bold: true }
    const state = select(
      stateOf([{ text: "hello", marks: [mark("notBold"), mark("italic")] }]),
      1,
      6,
    )

    expect(titleSelectionAttributes(asView(state), style)).toEqual({
      bold: false,
      italic: true,
    })
  })

  it("inherits the row style where the selection says nothing", () => {
    const style: NodeStyle = { bold: true, color: "var(--color-red)" }
    const state = select(stateOf([{ text: "hello" }]), 1, 6)

    expect(titleSelectionAttributes(asView(state), style)).toEqual({
      bold: true,
      color: "var(--color-red)",
    })
  })

  it("is {} at a bare caret — a selection that carries no formatting", () => {
    // Not undefined: `{}` is what tells the panel there IS an editor, so a
    // click means the text and not the whole row.
    const state = select(stateOf([{ text: "hello" }]), 3)

    expect(titleSelectionAttributes(asView(state))).toEqual({})
  })
})

describe("overWholeTitle", () => {
  it("formats the whole title from a collapsed caret", () => {
    // The panel's buttons are a deliberate act on the row the menu was opened
    // over. Arming storedMarks answered them with nothing visible happening.
    const state = select(stateOf([{ text: "hello" }]), 3)

    const next = run(state, overWholeTitle(toggleTitleMark("bold")))

    expect(hasMark(next, "bold", 1, 6)).toBe(true)
    expect(next.storedMarks ?? []).toEqual([])
  })

  it("carries a value mark across the whole title too", () => {
    const preset = PRESETS.find((p) => p.color.startsWith("var(--preset-"))!
    const state = select(stateOf([{ text: "hello" }]), 1)

    const next = run(
      state,
      overWholeTitle(
        setTitleValueMarks({
          color: preset.color,
          backgroundColor: preset.backgroundColor,
        }),
      ),
    )

    expect(attributesOfMarks(titleMarksAt(select(next, 1, 6)))).toEqual({
      color: preset.color,
      backgroundColor: preset.backgroundColor,
    })
  })

  it("leaves a real selection alone", () => {
    const state = select(stateOf([{ text: "hello world" }]), 1, 6)

    const next = run(state, overWholeTitle(toggleTitleMark("bold")))

    expect(hasMark(next, "bold", 1, 6)).toBe(true)
    expect(hasMark(next, "bold", 6, 12)).toBe(false)
  })

  it("reports the whole title's marks from a bare caret", () => {
    // Reading has to agree with writing, or the Bold button lights up over a
    // half-bold title and then bolds the other half.
    const half = select(
      stateOf([{ text: "hel", marks: [mark("bold")] }, { text: "lo" }]),
      2,
    )
    expect(titleSelectionAttributes(asView(half))).toEqual({})

    const whole = select(stateOf([{ text: "hello", marks: [mark("bold")] }]), 2)
    expect(titleSelectionAttributes(asView(whole))).toEqual({ bold: true })
  })

  it("defers to an armed caret rather than widening", () => {
    // A pending Cmd+B is an explicit "this applies to what I type next", and
    // the panel is showing it as lit. Widening would answer the click by
    // formatting the row instead of cancelling the pending mark.
    const armed = run(
      select(stateOf([{ text: "hello" }]), 3),
      toggleTitleMark("bold"),
    )
    expect(armed.storedMarks?.map((m) => m.type.name)).toEqual(["bold"])

    const next = run(armed, overWholeTitle(toggleTitleMark("bold")))

    expect(next.storedMarks ?? []).toEqual([])
    expect(hasMark(next, "bold", 1, 6)).toBe(false)
  })

  it("keeps the storedMarks path on an empty title", () => {
    // Nothing to widen to, and arming the caret is the only thing that can
    // work there: type into a blank row and it comes out bold.
    const state = stateOf([])

    const next = run(state, overWholeTitle(toggleTitleMark("bold")))

    expect(attributesOfMarks(next.storedMarks ?? [])).toEqual({ bold: true })
  })
})
