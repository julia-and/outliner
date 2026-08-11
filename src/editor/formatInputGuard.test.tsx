// Guards for the `beforeinput` interception (formatInputGuard.ts) — Stage A of
// ios/DESIGN-native-edit-menu.md.
//
// The interesting half of this file is not the module in isolation, it is the
// module *reachable*. prosemirror-view installs one DOM listener per entry in
// its `handlers` table (node_modules/prosemirror-view/src/input.ts:46-58), and
// `beforeinput` is already an entry — assigned straight onto `handlers`, not
// `editHandlers`, at `:861` — so `initInput` has bound a listener for it before
// any plugin says a word. That listener runs `runCustomHandler` first and only
// falls through to ProseMirror's own Chrome-Android workaround when nothing
// claimed the event (`:84-88`, `:101-105`). Nothing in the title's plugin stack
// claims `beforeinput` besides this guard, so a real dispatched event is the
// only honest proof that the plugin is wired in at all. That is why these tests
// dispatch a DOM event rather than reaching for `view.someProp`, which is what
// TitleEditor.test.tsx does for keystrokes (`press`, :66-73) — there, the
// return value of `handleKeyDown` *is* the claim; here, the claim is the
// document changing and the event being cancelled.
//
// What jsdom cannot show, and what therefore is not asserted anywhere below:
//
//  - **That WebKit emits these inputTypes.** jsdom has no contentEditable and
//    no editing commands, so it never produces a `beforeinput` of its own;
//    every event here is synthetic. The three names come from the Input Events
//    spec and from WebKit's Format group, and only a device confirms the
//    mapping. Getting one wrong fails open (the guard ignores it), which is the
//    reason the lookup is an explicit allowlist and not a `startsWith("format")`
//    test — see the test for `formatStrikeThrough` below.
//
//  - **That `preventDefault()` actually cancels WebKit's editing command.**
//    There is no default action in jsdom to cancel, so `defaultPrevented` is
//    the only observable proxy for it. It is a faithful one — cancellation is
//    exactly what the flag means — but the DOM rewrite this guard exists to
//    stop cannot be reproduced here.
//
//  - **The Crepe body wiring** (`createFormatInputGuardPlugin`,
//    editor/crepeConfig.ts:99-123). Mounting a Crepe editor needs the whole
//    markdown stack plus layout, and the per-editor-factory decision it encodes
//    (two live Crepe instances sharing one `$prose` would corrupt each other's
//    teardown) is invisible from a headless test. The body is a browser and
//    simulator check.
//
//  - **Ordering against a competing `beforeinput` handler.** `someProp` stops
//    at the first `handleDOMEvents` entry returning truthy, so a plugin
//    registered earlier could shadow this one. The title's stack has no other
//    claimant; the Crepe body has two (prosemirror-history and
//    prosemirror-gapcursor — see the survey at the registration site in
//    editor/crepeConfig.ts), and they are safe only because their inputType
//    sets are disjoint from this one's. No test here would fail if that stopped
//    being true, and the Crepe stack is not mounted in this file at all.

import { describe, expect, it, vi } from "vitest"
import { act } from "@testing-library/react"
import * as Y from "yjs"
import { TextSelection } from "@milkdown/prose/state"
import type { EditorView } from "@milkdown/prose/view"
import { renderWithI18n } from "../testUtils"
import { createNode } from "../nodeOps"
import { getTitlesMap, titleOf, titleProjection } from "../titleFragment"
import {
  attributesOfMarks,
  titleMarksAt,
  type TitleToggleKey,
} from "../titleCommands"
import { TitleEditor } from "../components/TitleEditor"
import { formatBeforeInputProps, type FormatInputKey } from "./formatInputGuard"

// Same stub, same reason as TitleEditor.test.tsx:29-40: ProseMirror asks the
// DOM for client rects on any path that touches layout, and jsdom returns
// nothing at all, which throws inside coordsAtPos.
const rect = () => new DOMRect(0, 0, 1, 1)
for (const proto of [Element.prototype, Range.prototype]) {
  Object.defineProperty(proto, "getClientRects", {
    value: () => [rect()],
    configurable: true,
  })
  Object.defineProperty(proto, "getBoundingClientRect", {
    value: rect,
    configurable: true,
  })
}

/**
 * A live title editor over a real `Y.XmlFragment`.
 *
 * `rowStyleOn` is a parameter because it is the one input that changes what
 * Bold *means*: inside a bold row the toggle has to write `notBold` rather than
 * remove a mark that was never there (titleCommands.ts:146-171). The guard
 * reads it out of the handlers ref at event time, so a test can vary it here
 * and the plugin picks it up with no remount.
 */
function mount(
  doc: Y.Doc,
  id: string,
  rowStyleOn: (key: TitleToggleKey) => boolean = () => false,
) {
  const viewRef: { current: EditorView | null } = { current: null }
  // renderWithI18n, not render: TitleEditor mounts the selection toolbar, whose
  // labels are lingui macros and need a provider.
  const rendered = renderWithI18n(
    <TitleEditor
      doc={doc}
      nodeId={id}
      editable
      handlers={{ exitInsert: () => {}, rowStyleOn }}
      ariaLabel="Item title"
      viewRef={viewRef}
    />,
  )
  return { rendered, view: viewRef.current! }
}

/**
 * Dispatch the real thing, at the element ProseMirror actually listens on.
 *
 * `bubbles` matters: `eventBelongsToView` (input.ts:91-99) walks from
 * `event.target` up to `view.dom` for bubbling events, and a non-bubbling
 * synthetic would take a different branch than the browser's own event does.
 * `cancelable` matters more — `preventDefault()` on a non-cancelable event is
 * silently ignored, so a test that forgot it would pass the "mark landed"
 * assertion and quietly stop proving the interception.
 *
 * Wrapped in `act` because the command dispatches a transaction and
 * TitleEditor's `dispatchTransaction` calls `bump()` on every one of them
 * (TitleEditor.tsx:662) to re-render the toolbar.
 */
function beforeInput(
  view: EditorView,
  inputType: string,
  data: string | null = null,
): InputEvent {
  const event = new InputEvent("beforeinput", {
    inputType,
    data,
    bubbles: true,
    cancelable: true,
  })
  act(() => {
    view.dom.dispatchEvent(event)
  })
  return event
}

function select(view: EditorView, from: number, to: number) {
  act(() => {
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, from, to),
      ),
    )
  })
}

// The fragment's own view of the marks, not the EditorState's. This is the
// assertion that would have caught failure mode 3 in formatInputGuard.ts's
// header — a mark that is correct in the view and never reaches Yjs looks
// perfect until the next remount.
function marksOf(doc: Y.Doc, id: string) {
  return titleProjection(getTitlesMap(doc).get(id)).titleMarks
}

describe("formatInputGuard over a mounted title", () => {
  it("runs the title's own bold command and cancels the event", () => {
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, rendered } = mount(doc, id)
    select(view, 1, 6)

    const event = beforeInput(view, "formatBold")

    // Cancelled: WebKit's editing command never gets to touch the DOM.
    expect(event.defaultPrevented).toBe(true)
    // And the app's command ran in its place, all the way through to the
    // fragment — not just into the view.
    expect(marksOf(doc, id)).toEqual([{ bold: true, from: 0, to: 5 }])
    expect(titleOf(doc, id)).toBe("hello world")
    rendered.unmount()
  })

  it("runs the title's own italic command and cancels the event", () => {
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, rendered } = mount(doc, id)
    select(view, 1, 6)

    const event = beforeInput(view, "formatItalic")

    expect(event.defaultPrevented).toBe(true)
    expect(marksOf(doc, id)).toEqual([{ italic: true, from: 0, to: 5 }])
    rendered.unmount()
  })

  it("swallows formatUnderline and writes nothing", () => {
    // Underline is claimed *and dropped*, exactly as Cmd+U already is
    // (TitleEditor.tsx:440-443): neither schema in this app has the mark, so
    // there is no command to run, and letting the event through would have
    // WebKit inject a <u> that the next DOM re-parse deletes again — a flash,
    // plus a stray element through the fragment on the way. "Prevented, and
    // nothing written" is the whole contract, and both halves are load-bearing:
    // dropping the preventDefault re-opens the flash, and writing *anything*
    // would mean the guard invented a mark the schema cannot round-trip.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, rendered } = mount(doc, id)
    select(view, 1, 6)

    const event = beforeInput(view, "formatUnderline")

    expect(event.defaultPrevented).toBe(true)
    expect(marksOf(doc, id)).toBeUndefined()
    expect(attributesOfMarks(titleMarksAt(view.state))).toEqual({})
    expect(view.state.doc.textContent).toBe("hello world")
    // Not even a pending intent: the caret branch of applyMarkChange would have
    // shown up here rather than in the document.
    expect(view.state.storedMarks ?? []).toEqual([])
    rendered.unmount()
  })

  it("leaves an unrelated inputType alone", () => {
    // `insertText` is what every keystroke arrives as. Claiming it would break
    // typing outright, so the negative case is worth as much as the positive
    // ones. Note what this can and cannot assert: jsdom performs no default
    // action for `beforeinput`, so "passed through" is only observable as "not
    // cancelled" — the text does not appear here, and would not in a browser
    // either until the DOM change came back round through DOMObserver.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, rendered } = mount(doc, id)
    select(view, 1, 6)

    const event = beforeInput(view, "insertText", "x")

    expect(event.defaultPrevented).toBe(false)
    expect(titleOf(doc, id)).toBe("hello world")
    expect(marksOf(doc, id)).toBeUndefined()
    rendered.unmount()
  })

  it("bolding inside a bold row writes notBold, not a removal", () => {
    // The case the DOM path could never express, and the strongest argument for
    // the guard existing at all.
    //
    // Un-bolding a word inside a bold ROW is not "remove the bold mark" — the
    // word carries no mark, the row's NodeStyle does. It is "write `notBold`"
    // (titleCommands.ts:146-171), and `notBold` has a deliberately empty
    // parseDOM so pasted HTML can never invent one (titleSchema.ts:69-73).
    // WebKit's own command strips a <b> that was never there, the re-parse
    // produces no mark at all, and the row style paints the word bold again:
    // the gesture is a visible no-op with no way for the user to tell why.
    //
    // Asserted twice on purpose. `attributesOfMarks` is the vocabulary the rest
    // of the app reads marks in, and `{bold: false}` is an *explicit override*
    // rather than "no bold" (titleCommands.ts:85-87). The fragment assertion is
    // the second half: y-prosemirror's equalYTextPText compares mark counts, so
    // a same-count swap can be correct in the view and never reach the
    // Y.XmlText — which is exactly why the command splits its write into two
    // transactions (titleCommands.ts:282-338), and this is the guard arriving
    // on that path rather than around it.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, rendered } = mount(doc, id, (key) => key === "bold")
    select(view, 1, 6)

    const event = beforeInput(view, "formatBold")

    expect(event.defaultPrevented).toBe(true)
    expect(attributesOfMarks(titleMarksAt(view.state))).toEqual({ bold: false })
    expect(marksOf(doc, id)).toEqual([{ bold: false, from: 0, to: 5 }])
    rendered.unmount()
  })

  it("arms storedMarks at a caret instead of formatting the whole title", () => {
    // Which command the guard routes to is a real choice, and the wrong one is
    // invisible over a range. `toggleTitleMark` at a collapsed caret means
    // "bold what I type next"; `overWholeTitle` — the panel's wrapper — would
    // widen to the whole row and bold text nobody selected
    // (titleCommands.ts:228-245). A callout Bold at a caret has to behave like
    // Cmd+B, because it is the same intent arriving by another door.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello")
    const { view, rendered } = mount(doc, id)
    select(view, 3, 3)

    beforeInput(view, "formatBold")

    expect(view.state.storedMarks?.map((m) => m.type.name)).toEqual(["bold"])
    expect(marksOf(doc, id)).toBeUndefined()
    rendered.unmount()
  })
})

describe("formatBeforeInputProps", () => {
  // The module on its own, for the parts of its contract a mounted view cannot
  // show: what it refuses to claim, what it does with an event that is not an
  // InputEvent, and that it declines to act on a read-only view.
  const fakeView = { editable: true } as EditorView

  const propsFor = (run: (key: FormatInputKey, view: EditorView) => void) =>
    formatBeforeInputProps(run)

  it("leaves a read-only view alone", () => {
    // `handleDOMEvents` fires even when the view is not editable —
    // `runCustomHandler` runs ahead of the editable check in `dispatchEvent`
    // (prosemirror-view/src/input.ts:101-103) — unlike `handleKeyDown`, which
    // only ever reaches an editable view. A title in nav mode is exactly that
    // case: read-only, arrow keys driving the outline, and it must not take a
    // Bold from the macOS Format menu. Nothing is cancelled either, because
    // there is no editing command to cancel on a view that cannot be edited.
    const run = vi.fn()
    const event = new InputEvent("beforeinput", {
      inputType: "formatBold",
      cancelable: true,
    })

    const handled = propsFor(run).beforeinput!(
      { editable: false } as EditorView,
      event,
    )

    expect(handled).toBe(false)
    expect(event.defaultPrevented).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it("claims and cancels a recognised inputType, forwarding key and view", () => {
    // Swallowing is unconditional — a recognised inputType never goes back to
    // WebKit, whatever the command behind it did. That used to be a rule this
    // test enforced against an advisory boolean; `run` now returns void, so the
    // type system enforces it and this test only has to pin the claim itself.
    const run = vi.fn()
    const event = new InputEvent("beforeinput", {
      inputType: "formatBold",
      cancelable: true,
    })

    const handled = propsFor(run).beforeinput!(fakeView, event)

    expect(handled).toBe(true)
    expect(event.defaultPrevented).toBe(true)
    // The view is forwarded, not captured. This is the one deviation from the
    // design doc's §4.2 signature and it exists because the title's plugin is
    // constructed inside `EditorState.create`, before the EditorView it will
    // belong to exists (TitleEditor.tsx:626-647) — there is nothing to capture.
    expect(run).toHaveBeenCalledExactlyOnceWith("bold", fakeView)
  })

  it("ignores format inputTypes it has no command for", () => {
    // The allowlist, stated as a test. WebKit's `.format` group is only three
    // items, but the inputType namespace it shares is a dozen more —
    // formatStrikeThrough, formatBackColor, formatFontName, formatJustifyCenter
    // — and a `startsWith("format")` guard would swallow all of them into a
    // `run` with nothing behind it. That trades a bug you can see (WebKit
    // rewriting the DOM) for one you cannot (an input that silently does
    // nothing), which is the worse of the two.
    const run = vi.fn(() => true)
    const props = propsFor(run)

    for (const inputType of [
      "formatStrikeThrough",
      "formatBackColor",
      "formatFontName",
      "formatJustifyCenter",
      "insertParagraph",
      "deleteContentBackward",
    ]) {
      const event = new InputEvent("beforeinput", {
        inputType,
        cancelable: true,
      })
      expect(props.beforeinput!(fakeView, event), inputType).toBe(false)
      expect(event.defaultPrevented, inputType).toBe(false)
    }
    expect(run).not.toHaveBeenCalled()
  })

  it("does not throw on an event with no inputType", () => {
    // Every browser that fires `beforeinput` fires an InputEvent, so this is
    // not a real-world path — but ProseMirror hands the handler whatever was
    // dispatched at `view.dom`, a test or a stray synthetic Event included, and
    // reading `.inputType` off a plain Event yields undefined. The lookup has
    // to treat that as "not ours" rather than as a key.
    const run = vi.fn(() => true)
    const event = new Event("beforeinput", { cancelable: true })

    const handled = propsFor(run).beforeinput!(fakeView, event as InputEvent)

    expect(handled).toBe(false)
    expect(event.defaultPrevented).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })
})
