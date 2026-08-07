// The format actions for an outline title: what the panel's buttons and the
// Cmd+B/I/S/E chords both run, so those two can never drift apart.
//
// Pure ProseMirror — no React, no Yjs, no DOM. The `Y.XmlFragment` is written
// by `ySyncPlugin` as a consequence of the transaction, never by these
// functions.
//
// The rule worth stating twice: **a collapsed caret sets `storedMarks`.**
// "Bold, then type" is the reason this branch exists, and a command that
// returned false on an empty selection would hand the action back to the
// whole-row NodeStyle fallback — the behaviour being replaced.

import {
  TextSelection,
  type Command,
  type EditorState,
  type Transaction,
} from "@milkdown/prose/state"
import type { Mark, MarkType } from "@milkdown/prose/model"
import type { EditorView } from "@milkdown/prose/view"
import type { MarkAttributes, NodeStyle } from "./types"
import { effectiveAttributes } from "./titleMarks"
import {
  NEGATED_MARKS,
  titleSchema,
  type NegatableKey,
  type ValueMarkName,
} from "./titleSchema"

/** What a format button toggles. `code` is the one with no row-level form. */
export type TitleToggleKey = NegatableKey | "code"

const NEGATED_TO_KEY = new Map<string, NegatableKey>(
  Object.entries(NEGATED_MARKS).map(([key, negated]) => [
    negated,
    key as NegatableKey,
  ]),
)

function markType(name: string): MarkType | undefined {
  return titleSchema.marks[name]
}

// --- Reading ----------------------------------------------------------------

/**
 * The marks covering the **whole** selection — the set a button reports on and
 * a toggle decides from.
 *
 * Whole, not "anywhere in": a mark on half the range must read as off, so that
 * bolding a half-bold selection bolds all of it rather than un-bolding the half
 * that already was.
 *
 * A collapsed caret reports `storedMarks` when they are set (that is what a
 * pending Cmd+B looks like) and the marks at the caret otherwise.
 */
export function titleMarksAt(state: EditorState): readonly Mark[] {
  const { from, to, empty, $from } = state.selection
  if (empty) return state.storedMarks ?? $from.marks()

  let common: readonly Mark[] | null = null
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText) return
    // nodesBetween also visits a node that merely touches the boundary; a run
    // outside the selection must not veto a mark that covers all of it.
    if (pos >= to || pos + node.nodeSize <= from) return
    // Boolean(), not `!== undefined`: prosemirror-model's Mark.isInSet returns
    // *false* for a miss, so an undefined check keeps every mark and the
    // intersection silently degenerates into "the first run's marks".
    common =
      common === null
        ? node.marks
        : common.filter((mark) => Boolean(mark.isInSet(node.marks)))
  })
  return common ?? []
}

/** PM marks -> the MarkAttributes vocabulary the rest of the app speaks. */
export function attributesOfMarks(marks: readonly Mark[]): MarkAttributes {
  const out: MarkAttributes = {}
  for (const mark of marks) {
    const name = mark.type.name
    const negated = NEGATED_TO_KEY.get(name)
    if (negated) {
      // `notBold` is not "no bold": it is the explicit override of a bold row.
      out[negated] = false
      continue
    }
    const value: unknown = mark.attrs.value
    switch (name) {
      case "bold":
      case "italic":
      case "strikethrough":
      case "code":
        out[name] = true
        break
      case "color":
      case "backgroundColor":
        if (typeof value === "string") out[name] = value
        break
      case "fontFamily":
        if (typeof value === "string") out.fontFamily = value
        break
      default:
        break
    }
  }
  return out
}

/**
 * What the format panel shows, or `undefined` when there is no live editor to
 * read — which is the panel's signal that it is editing the row's NodeStyle
 * instead.
 *
 * Layered over the row style: a range inside a bold row *is* bold with no mark
 * saying so, and a button that read the marks alone would report "off" over
 * visibly bold text — then write `bold: true` and change nothing.
 *
 * Read over the whole title at a collapsed caret, because that is what the
 * click will act on — see `wholeTitleState`. The cost is that a pending
 * keyboard Cmd+B does not show in the panel; the panel is not where that intent
 * is expressed.
 */
export function titleSelectionAttributes(
  view: EditorView | null | undefined,
  style?: NodeStyle,
): MarkAttributes | undefined {
  if (!view || view.isDestroyed) return undefined
  return effectiveAttributes(
    style,
    attributesOfMarks(titleMarksAt(wholeTitleState(view.state))),
  )
}

// --- Writing ----------------------------------------------------------------

/**
 * Toggle bold/italic/strikethrough/code over the selection.
 *
 * `toggleMark` from prosemirror-commands cannot express this: turning bold off
 * inside a bold *row* is not "remove the bold mark", it is "write the notBold
 * mark" — the `MarkAttributes.bold: false` override, which is a shipped
 * feature. `rowOn` is what the row's NodeStyle says about `key`.
 */
export function toggleTitleMark(key: TitleToggleKey, rowOn = false): Command {
  return (state, dispatch, view) => {
    const type = markType(key)
    if (!type) return false
    const negated = key === "code" ? undefined : markType(NEGATED_MARKS[key])

    // The mark wins over the row style; with neither, the row style is the
    // effective state. Reading the mark alone would see "not bold" inside a
    // bold row and write `bold: true`, which changes nothing visible.
    const explicit = attributesOfMarks(titleMarksAt(state))[key]
    const effective = explicit === undefined ? rowOn : explicit
    // Off over a row that is on needs the explicit negation; off over a plain
    // row is simply the absence of both marks.
    const add = !effective ? type : rowOn ? negated : undefined

    if (!dispatch) return true
    applyMarkChange(
      state,
      dispatch,
      view,
      [type, negated],
      add ? [add.create()] : [],
    )
    return true
  }
}

/**
 * Set (or clear, with `undefined`) the marks that carry a whitelisted value:
 * colour, background colour, font family. Several at once, so a preset lands as
 * one transaction and therefore one undo step.
 */
export function setTitleValueMarks(
  values: Partial<Record<ValueMarkName, string | undefined>>,
): Command {
  return (state, dispatch, view) => {
    const remove: MarkType[] = []
    const add: Mark[] = []
    for (const name of Object.keys(values) as ValueMarkName[]) {
      const type = markType(name)
      if (!type) continue
      remove.push(type)
      const value = values[name]
      if (value !== undefined) add.push(type.create({ value }))
    }
    if (remove.length === 0) return false
    if (!dispatch) return true
    applyMarkChange(state, dispatch, view, remove, add)
    return true
  }
}

/**
 * Drop every title mark over the selection — the selection toolbar's eraser.
 *
 * Every mark type in the schema, the negations included: `notBold` is a mark
 * like any other (titleSchema.ts), and leaving it behind would keep a word
 * explicitly un-bolded inside a bold row after a "clear formatting".
 *
 * The row's NodeStyle is deliberately untouched, so a range inside a bold row
 * goes back to *being* bold. Resetting the row layer stays with the panel's
 * "Clear all", whose `clearMarks` path formats the whole title unconditionally
 * (titleFragment.ts) and so cannot serve a range at all.
 *
 * Range-only. A collapsed caret would reach `applyMarkChange`'s storedMarks
 * branch and arm "erase what I type next", which is not an action anything
 * offers — the toolbar does not render without a range.
 *
 * One transaction reaches the doc rather than the usual two: the removal step
 * dispatches and the addition step builds no steps at all. That is correct
 * here — a pure removal changes the mark *count*, which is exactly what
 * `equalYTextPText` notices.
 */
export function clearTitleMarksInSelection(): Command {
  return (state, dispatch, view) => {
    if (state.selection.empty) return false
    if (!dispatch) return true
    applyMarkChange(state, dispatch, view, Object.values(titleSchema.marks), [])
    return true
  }
}

/**
 * Runs `command` over the whole title when the selection is collapsed.
 *
 * This is for the **panel**, not the keymap. Clicking a button in a menu is a
 * deliberate act on the row the menu was opened over, and arming `storedMarks`
 * answers it with nothing visible happening — the user clicks Bold on a row
 * they can see and the row does not change. Cmd+B at a caret is the opposite
 * intent ("bold what I type next"), it reaches `toggleTitleMark` straight from
 * `titleKeymapPlugin`, and it never comes through here.
 *
 * The widened selection is dispatched with the marks, so the row shows what was
 * formatted. An empty title has no range to widen to and keeps the
 * `storedMarks` behaviour, which is the only thing that can work there.
 */
export function overWholeTitle(command: Command): Command {
  return (state, dispatch, view) =>
    command(wholeTitleState(state), dispatch, view)
}

/**
 * `state` with a collapsed selection widened to cover the whole title, and
 * `state` itself when there is nothing to widen.
 *
 * Both the panel's reading and its writing go through this, and they have to:
 * reading from the caret while writing over the title is how you get a Bold
 * button that lights up over a half-bold title and then bolds the other half.
 *
 * `storedMarks` is the one thing that survives, and the distinction is between
 * an *armed* caret and a bare one. Non-null means something explicitly said
 * "this applies to what I type next" — a Cmd+B the panel is still showing as
 * lit — and widening would answer that click by formatting the row instead of
 * cancelling the pending mark. A bare caret has expressed no such intent, so a
 * click on it means the item.
 */
function wholeTitleState(state: EditorState): EditorState {
  if (state.storedMarks) return state
  // Single-block schema: position 1 is the first character, content.size - 1
  // the last. `<= 1` is the empty title.
  const end = state.doc.content.size - 1
  if (!state.selection.empty || end <= 1) return state
  return state.apply(
    state.tr.setSelection(TextSelection.create(state.doc, 1, end)),
  )
}

/** Runs `command` against a view that may not be mounted. Never throws. */
export function runTitleCommand(
  view: EditorView | null | undefined,
  command: Command,
): boolean {
  if (!view || view.isDestroyed) return false
  return command(view.state, view.dispatch.bind(view), view)
}

/**
 * Drop `remove`, then apply `add`, over the selection — or over `storedMarks`
 * when the selection is collapsed.
 *
 * The removal and the addition are **two transactions**, and that is not
 * stylistic. y-prosemirror decides whether a text run needs writing to Yjs with
 * `equalYTextPText`, which compares the *number* of marks and then, per delta
 * attribute, `equalAttrs(attr, pmarks.find(same name)?.attrs)` — and
 * `equalAttrs({}, undefined)` is **true**. So swapping one attribute-less mark
 * for another over an identical run (exactly `bold` -> `notBold`, the
 * un-bold-a-word-inside-a-bold-row action) reads as "unchanged" and never
 * reaches the fragment: correct in the view, silently absent everywhere else,
 * and gone on the next remount. Splitting it means each step changes the mark
 * *count*, which the comparison does notice.
 *
 * Both are dispatched through the same `dispatch`, milliseconds apart, so the
 * UndoManager's 500ms capture window still makes them one undo step.
 */
function applyMarkChange(
  state: EditorState,
  dispatch: (tr: Transaction) => void,
  view: EditorView | undefined,
  remove: (MarkType | undefined)[],
  add: readonly Mark[],
): void {
  const { from, to, empty, $from } = state.selection
  if (empty) {
    let marks: readonly Mark[] = state.storedMarks ?? $from.marks()
    marks = marks.filter((mark) => !remove.includes(mark.type))
    // addToSet, not concat: it is what applies the schema's `excludes` rules,
    // so a stored `bold` cannot survive alongside the `notBold` replacing it.
    for (const mark of add) marks = mark.addToSet(marks)
    dispatch(state.tr.setStoredMarks(marks))
    return
  }

  // No scrollIntoView on either: a mark does not move the caret, so there is
  // nothing to scroll to — and it is the one call in this path that needs
  // layout, which no headless test has.
  let current = state
  const step = (build: (tr: Transaction) => void) => {
    const tr = current.tr
    build(tr)
    if (tr.steps.length === 0) return
    dispatch(tr)
    // A live view has already applied it; without one (headless), follow along
    // so the second transaction is built on the first one's result.
    current = view && !view.isDestroyed ? view.state : current.apply(tr)
  }

  step((tr) => {
    for (const type of remove) if (type) tr.removeMark(from, to, type)
  })
  step((tr) => {
    for (const mark of add) tr.addMark(from, to, mark)
  })
}
