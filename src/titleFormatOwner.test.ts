// Guards for the title's `FormatOwner` adapter (src/titleFormatOwner.ts) — the
// half of Stage 2 that decides what the iOS callout offers over a title
// selection, and what actually happens when one of those verbs is tapped.
//
// A real `EditorView` over a real `Y.XmlFragment`, built here rather than
// through `TitleEditor`, because every question below is about the adapter and
// two of them need control the component does not expose: flipping `editable`
// without the focus/caret side effects of its editable effect, and destroying
// the view while keeping the fragment around to assert against. The component's
// own wiring — which mount claims, which teardown releases — is
// src/components/TitleEditor.test.tsx.
//
// Writes are asserted twice, and that is the idiom the rest of the title suite
// established for a reason: `attributesOfMarks` is the vocabulary the app reads
// marks in, and `titleProjection` is the fragment's own view. y-prosemirror
// decides whether a run needs writing to Yjs by comparing mark *counts*
// (titleCommands.ts:282-338), so a same-count swap — exactly `bold` → `notBold`
// — can be correct in the view and never reach the `Y.XmlText`: right on
// screen, absent everywhere else, gone on the next remount.
//
// What jsdom cannot reach, named precisely:
//
//  - **The callout.** There is no UIKit here and no edit menu, so nothing below
//    proves that presenting one leaves the selection alone. That is measured,
//    on iOS 26.5, in ios/DESIGN-native-edit-menu.md §11 G0.4 — zero focusout,
//    zero window blur, selection byte-identical at build time and inside the
//    handler — and it is the measurement the absent `restoreIfCollapsed` and
//    the absent `|| !document.hasFocus()` both rest on.
//
//  - **`document.hasFocus()` as a discriminator.** jsdom reports the document
//    focused always, so the one test that needs it false stubs it. That stub is
//    what makes "focus alone, no escape hatch" observable at all; without it
//    both the shipped predicate and the design's superseded one answer the
//    same.
//
//  - **Layout.** Every rect below is the same 1x1 stub as the rest of the
//    suite, so nothing here says anything about where a menu would appear.

import { afterEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import {
  AllSelection,
  EditorState,
  TextSelection,
  type Plugin,
} from "@milkdown/prose/state"
import { EditorView } from "@milkdown/prose/view"
import { initProseMirrorDoc, ySyncPlugin, ySyncPluginKey } from "y-prosemirror"
// Imported for its side effect: it loads and activates the English catalog for
// the test runtime (testUtils.tsx:7-9). `t` throws outright when no locale is
// active (@lingui/core, `I18n._`), and `items()` translates every title it
// returns — so without this the first assertion in this file explodes rather
// than failing. Component suites get the same activation via `renderWithI18n`;
// nothing here renders React.
import "./testUtils"
import { createNode, getNodesMap } from "./nodeOps"
import { getTitlesMap, titleOf, titleProjection } from "./titleFragment"
import { attributesOfMarks, titleMarksAt } from "./titleCommands"
import type { TitleToggleKey } from "./titleCommands"
import { titleSchema } from "./titleSchema"
import { makeTitleFormatOwner } from "./titleFormatOwner"

// Same stub and same reason as TitleEditor.test.tsx:29-40: ProseMirror asks the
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

const teardown: Array<() => void> = []
afterEach(() => {
  while (teardown.length) teardown.pop()?.()
})

/**
 * A live title view bound to `id`'s fragment, mounted into the document.
 *
 * Connected on purpose: jsdom only lets an element take focus while it is in
 * the document (jsdom/living/helpers/focusing.js), and `active()` is
 * `view.hasFocus()`, so a detached host would make every activity assertion
 * below trivially false for the wrong reason.
 *
 * `mount: host` mirrors TitleEditor.tsx:665-666, which makes `view.dom === host`
 * — the same arrangement whose teardown leaves the host focused, and the reason
 * the component needs a sync in its mount effect at all.
 */
function mount(doc: Y.Doc, id: string) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const fragment = getTitlesMap(doc).get(id)!
  const { doc: pmDoc, mapping } = initProseMirrorDoc(fragment, titleSchema)
  let editable = true
  const view = new EditorView(
    { mount: host },
    {
      state: EditorState.create({
        doc: pmDoc,
        // ySyncPlugin alone. The keymap, the beforeinput guard and the link
        // decorations are all irrelevant here, and leaving them out is what
        // makes a failure in this file point at the adapter.
        plugins: [ySyncPlugin(fragment, { mapping }) as Plugin],
      }),
      editable: () => editable,
    },
  )
  teardown.push(() => {
    view.destroy()
    host.remove()
  })
  return {
    view,
    /** What Escape does: read-only, still mounted, selection intact. */
    setEditable(next: boolean) {
      editable = next
      view.setProps({ editable: () => editable })
    },
    destroy() {
      view.destroy()
      host.remove()
    },
  }
}

function select(view: EditorView, from: number, to: number) {
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)),
  )
}

// The outline's single manager, constructed exactly as the app's is
// (TitleEditor.test.tsx:265-268). Only `stopCapturing` is asserted on, but a
// real one is cheap and a stub would not catch a signature change.
const managerFor = (doc: Y.Doc) =>
  new Y.UndoManager([getNodesMap(doc), getTitlesMap(doc)], {
    trackedOrigins: new Set([null, ySyncPluginKey]),
  })

// The fragment's own view of the marks, not the EditorState's.
function marksOf(doc: Y.Doc, id: string) {
  return titleProjection(getTitlesMap(doc).get(id)).titleMarks
}

describe("makeTitleFormatOwner", () => {
  const ALL_FIVE = [
    { key: "bold", title: "Bold" },
    { key: "italic", title: "Italic" },
    { key: "strikethrough", title: "Strikethrough" },
    { key: "code", title: "Inline code" },
    { key: "clear", title: "Clear formatting" },
  ]

  it("publishes all five verbs over a range, in the measured order", () => {
    // The order is a design decision rather than a list
    // (ios/DESIGN-native-edit-menu.md §11 G0.5): the compact callout bar holds
    // five slots plus a chevron and WebKit takes three, so exactly two custom
    // verbs reach page one over a range and one at a caret. Bold and Italic are
    // those two, and a reordering that pushed Strikethrough forward would be
    // invisible in every other test.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view } = mount(doc, id)
    const owner = makeTitleFormatOwner(view, () => undefined, undefined)

    select(view, 1, 6)
    expect(owner.items()).toEqual(ALL_FIVE)
    expect(owner.surface).toBe("title")
    expect(owner.token).toBe(view)
  })

  it("publishes the same five at a caret, and over a range with no text in it", () => {
    // The contract that replaced the caret trim, pinned on the three selections
    // that used to move the list. `code` and `clear` really do decline a
    // collapsed selection (`clearTitleMarksInSelection` returns false —
    // titleCommands.ts:219-221 — and `code` has no row-level form), so at a
    // caret they are two rows that do nothing. That is the deliberate trade
    // (§6, and `FormatOwner.items` in formatIntent.ts): a list that varies with
    // the selection is a list that can be stale by the time UIKit reads the
    // cache synchronously, and on iOS a verb missing from the callout has no
    // other surface to be reached from — the web pill is suppressed there
    // (SelectionToolbar.tsx:417) and there is no FormatPanel. An inert row is
    // recoverable; an unreachable verb is not.
    //
    // The third selection is the interesting one and it is genuinely reachable:
    // Select All over an EMPTY title straddles the paragraph, so
    // `selection.empty` is false while there is plainly no text — and §11 G0.5
    // measured the caret callout as `Paste | Select | Select All | Bold ›`, one
    // tap away. It used to be the case the old predicate existed for. Now
    // nothing in this file branches on it, which is the assertion.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "")
    const { view } = mount(doc, id)
    const owner = makeTitleFormatOwner(view, () => undefined, undefined)

    select(view, 1, 1)
    expect(owner.items()).toEqual(ALL_FIVE)

    view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)))
    const { empty, from, to } = view.state.selection
    expect(empty).toBe(false)
    expect(view.state.doc.textBetween(from, to)).toBe("")
    expect(owner.items()).toEqual(ALL_FIVE)
  })

  it("is live only while the view is focused and editable", () => {
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, setEditable } = mount(doc, id)
    const owner = makeTitleFormatOwner(view, () => undefined, undefined)

    // Mounted but never focused. The note header is permanently editable and
    // spends most of its life exactly here, and it must not be what a callout
    // opened over an outline row formats.
    expect(owner.active()).toBe(false)

    view.dom.focus()
    expect(owner.active()).toBe(true)

    // The predicate is `view.hasFocus()` alone. The design carried
    // `view.hasFocus() || !document.hasFocus()`, to tell "focus moved elsewhere
    // in the page" from "a UIKit menu took over" — and §11 G0.4 measured that
    // presenting the callout produces no blur of either kind, so there is
    // nothing to discriminate and the clause would only keep the menu live
    // while the user is in another app. jsdom reports the document focused
    // always, so the stub is the only way to make the difference observable:
    // with the superseded clause this expectation reads `true`.
    view.dom.blur()
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false)
    expect(owner.active()).toBe(false)
    hasFocus.mockRestore()

    view.dom.focus()
    expect(owner.active()).toBe(true)

    // Escape. The view stays mounted with its selection intact so the format
    // panel can still read it (TitleEditor.tsx:1-7), it dispatches no
    // transaction and it fires no blur — so `active` being false here is the
    // only thing standing between the callout and formatting a row the user is
    // not editing.
    setEditable(false)
    expect(owner.active()).toBe(false)
  })

  it("un-bolds a word inside a bold row by writing notBold, reading the row style at tap time", () => {
    // Two failures in one test, because they share a setup.
    //
    // First: `rowOn`. Un-bolding a word inside a bold ROW is not "remove the
    // bold mark" — the word carries no mark, the row's NodeStyle paints it — it
    // is "write `notBold`" (titleCommands.ts:146-171). Passing `false` here
    // would dispatch a transaction that changes nothing visible.
    //
    // Second: the getter. `rowStyleOn` is swapped in *after* the owner is
    // built, which is what a real row does on every render — the node snapshot
    // is rebuilt on every keystroke, so `TitleEditor` keeps its handlers in a
    // mutable ref (TitleEditor.tsx:609-610) and this owner is constructed once
    // in the mount effect. A captured `rowStyleOn` would answer for whatever
    // the style was at mount and this assertion would come back `{bold: true}`.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view } = mount(doc, id)
    const undoManager = managerFor(doc)
    // A mutable holder, because that is what the component has: `handlersRef`
    // (TitleEditor.tsx:609-610). Reading through it is the only way the owner
    // can see a style that changed after it was built.
    const handlers: { rowStyleOn?: (key: TitleToggleKey) => boolean } = {}
    const owner = makeTitleFormatOwner(
      view,
      () => handlers.rowStyleOn,
      undoManager,
    )
    const stopCapturing = vi.spyOn(undoManager, "stopCapturing")

    select(view, 1, 6)
    handlers.rowStyleOn = (key) => key === "bold"
    owner.run("bold")

    expect(attributesOfMarks(titleMarksAt(view.state))).toEqual({ bold: false })
    expect(marksOf(doc, id)).toEqual([{ bold: false, from: 0, to: 5 }])
    expect(titleOf(doc, id)).toBe("hello world")
    // Its own undo step, matching the pill's clicks (SelectionToolbar.tsx:261)
    // rather than the keymap's coalescing — and deliberately NOT matching the
    // beforeinput guard, which follows the keymap because what still arrives
    // there is keyboard-shaped (TitleEditor.tsx:493-506). A menu tap is an
    // isolated gesture; a Cmd+B mid-word is part of the typing around it.
    expect(stopCapturing).toHaveBeenCalledTimes(1)
  })

  it("bolds with no row style and no undo manager, as the note header does", () => {
    // The header's exact configuration: it is passed no `undoManager`
    // (EditorView.tsx:405-410) and its handlers may carry no `rowStyleOn` at
    // all. Both are optional chains in the adapter, and an owner that threw on
    // either would take out the one surface that has no fallback UI on native —
    // the pill is suppressed there (SelectionToolbar.tsx:417).
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view } = mount(doc, id)
    const owner = makeTitleFormatOwner(view, () => undefined, undefined)

    select(view, 1, 6)
    owner.run("bold")

    expect(marksOf(doc, id)).toEqual([{ bold: true, from: 0, to: 5 }])
  })

  it("clears every mark over the range", () => {
    // The one verb that is not a toggle: `clear` branches to
    // `clearTitleMarksInSelection`, which takes no key. It is also the only
    // published key that would index `undefined` in a toggle table, which is
    // why `runFormatIntent` validates against the owner's own list.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view } = mount(doc, id)
    const owner = makeTitleFormatOwner(view, () => undefined, undefined)

    select(view, 1, 6)
    owner.run("bold")
    expect(marksOf(doc, id)).toEqual([{ bold: true, from: 0, to: 5 }])

    owner.run("clear")

    expect(marksOf(doc, id)).toBeUndefined()
    expect(titleOf(doc, id)).toBe("hello world")
  })

  it("declines a verb over a row that has gone read-only", () => {
    // The stale-cache case. Escape flips the row to read-only without a
    // transaction and without a blur, and the native menu is a cache that
    // outlives the page — so a tap CAN arrive against a menu built before the
    // flip. §6's contract is that degradation is always "missing, never wrong";
    // without a refusal somewhere the callout would format a row the user is
    // navigating.
    //
    // Asserted here on `run` directly, which is now the *second* of two
    // refusals rather than the only one: `runFormatIntent` asks `active()`
    // before it dispatches (formatIntent.ts, tested there), and `active()` is
    // false for a read-only view too. The guard in `run` is kept because it
    // sits one call from `runTitleCommand` and covers anything that ever holds
    // this owner without going through the slot — this test being the first
    // such caller. Deleting the route guard leaves this green and deleting this
    // leaves the route guard's test green; that is defence in depth, and both
    // are asserted so neither can be removed silently.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, setEditable } = mount(doc, id)
    const owner = makeTitleFormatOwner(view, () => undefined, undefined)

    select(view, 1, 6)
    setEditable(false)
    owner.run("bold")

    expect(marksOf(doc, id)).toBeUndefined()
    expect(attributesOfMarks(titleMarksAt(view.state))).toEqual({})
    expect(view.state.storedMarks ?? []).toEqual([])
  })

  it("is inert once the view is destroyed", () => {
    // The virtualizer can scroll the active row out from under a presented
    // callout, and the tap arrives afterwards with nowhere to report a throw:
    // `WebShell.send` runs the call in a detached `Task` whose only failure
    // path is a `#if DEBUG` print (ios/OlApp/WebShell.swift:57-81).
    //
    // Asserted as an outcome, not as a line. Two guards produce it — the
    // adapter's own `view.isDestroyed` (titleFormatOwner.ts:161) and
    // `runTitleCommand`'s (titleCommands.ts:278) — and deleting either one
    // alone leaves this test green, because the other still declines. That is
    // defence in depth rather than a redundancy to trim: the adapter's guard is
    // also what keeps `undoManager.stopCapturing()` off a destroyed view, which
    // nothing here can see.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "gone")
    const { view, destroy } = mount(doc, id)
    const owner = makeTitleFormatOwner(view, () => undefined, undefined)

    select(view, 1, 5)
    destroy()

    expect(view.isDestroyed).toBe(true)
    expect(owner.active()).toBe(false)
    expect(() => owner.run("bold")).not.toThrow()
    expect(marksOf(doc, id)).toBeUndefined()
    expect(titleOf(doc, id)).toBe("gone")
  })
})
