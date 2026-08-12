// Headless guards for the title editor.
//
// jsdom has no contentEditable, no composition and no layout, so keystrokes,
// IME and row-height parity belong in the browser suite. What *is* provable
// here is everything the critics called unprovable: that a view mounts over a
// real Y.XmlFragment at all, that the commands reach the fragment, and that a
// destroyed view is inert. Two of these tests exist because they failed first.

import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { act } from "@testing-library/react"
import { renderWithI18n } from "../testUtils"
import * as Y from "yjs"
import { TextSelection } from "@milkdown/prose/state"
import type { EditorView } from "@milkdown/prose/view"
import { ySyncPluginKey } from "y-prosemirror"
import { createNode, getNodesMap } from "../nodeOps"
import { getTitlesMap, titleOf, titleProjection } from "../titleFragment"
import {
  runTitleCommand,
  setTitleValueMarks,
  titleSelectionAttributes,
  toggleTitleMark,
} from "../titleCommands"
import {
  resetFormatIntent,
  runFormatIntent,
  setFormatPublisher,
  type FormatMenuState,
} from "../formatIntent"
import { TitleEditor } from "./TitleEditor"

const handlers = { exitInsert: () => {}, rowStyleOn: () => false }

// ProseMirror's scrollToSelection asks the DOM for client rects; jsdom has no
// layout and returns nothing at all, which throws inside coordsAtPos.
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

function mount(doc: Y.Doc, id: string, undoManager?: Y.UndoManager) {
  const viewRef: { current: EditorView | null } = { current: null }
  // renderWithI18n, not render: the selection toolbar this mounts uses lingui
  // macros, which need a provider.
  const rendered = renderWithI18n(
    <TitleEditor
      doc={doc}
      nodeId={id}
      editable
      handlers={handlers}
      ariaLabel="Item title"
      undoManager={undoManager}
      viewRef={viewRef}
    />,
  )
  return { rendered, viewRef, view: viewRef.current! }
}

/**
 * What ProseMirror's own keydown listener does with a chord while the view is
 * editable. Going through `someProp` rather than dispatching a DOM event is
 * deliberate: jsdom would run the listener but the assertions here are about
 * what the plugin claims, and `handleKeyDown`'s return value IS the claim.
 */
function press(view: EditorView, init: KeyboardEventInit & { key: string }) {
  let handled: boolean | undefined
  act(() => {
    const event = new KeyboardEvent("keydown", init)
    handled = view.someProp("handleKeyDown", (f) => f(view, event))
  })
  return handled === true
}

// matchesBinding reads metaKey on macOS and ctrlKey elsewhere, and jsdom is
// neither convincingly.
const MOD = { metaKey: true, ctrlKey: true }

function select(view: EditorView, from: number, to: number) {
  act(() => {
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, from, to),
      ),
    )
  })
}

/**
 * A title whose mode can move, and whose `autoFocus` can be false.
 *
 * `mount` above can do neither: its `editable` is hardcoded and it never
 * re-renders, while the native-menu tests below are about crossing exactly
 * those two lines. `autoFocus={false}` is not a contrivance either — it is what
 * `NoteHeader.tsx:117` passes, and the header is the view that mounts beside an
 * already-focused row.
 *
 * `setMode` is a re-render and nothing else, which is what Escape and Enter
 * really are: `editable` is not a dep of the mount effect, so the view survives
 * and only `TitleEditor`'s editable effect runs (TitleEditor.tsx:791-831).
 */
function mountMode(
  doc: Y.Doc,
  id: string,
  { editable = true, autoFocus = true } = {},
) {
  const viewRef: { current: EditorView | null } = { current: null }
  const element = (mode: boolean) => (
    <TitleEditor
      doc={doc}
      nodeId={id}
      editable={mode}
      autoFocus={autoFocus}
      handlers={handlers}
      ariaLabel="Item title"
      viewRef={viewRef}
    />
  )
  const rendered = renderWithI18n(element(editable))
  return {
    rendered,
    viewRef,
    setMode: (mode: boolean) => rendered.rerender(element(mode)),
  }
}

// Hoisted out of the toolbar suite below, because the native-menu suite needs
// the same signal: `mount: host` makes the host itself the contenteditable, so
// focusing `view.dom` is what fires TitleEditor's own focus listener and, with
// two views over one fragment, is the only thing that tells them apart.
function focus(view: EditorView) {
  act(() => {
    view.dom.focus()
  })
}

function marksOf(doc: Y.Doc, id: string) {
  return titleProjection(getTitlesMap(doc).get(id)).titleMarks
}

describe("TitleEditor", () => {
  it("mounts an existing fragment as an accessible textbox", () => {
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, rendered } = mount(doc, id)

    expect(view.state.doc.textContent).toBe("hello world")
    expect(view.dom.getAttribute("role")).toBe("textbox")
    expect(view.dom.getAttribute("aria-label")).toBe("Item title")
    expect(view.dom.getAttribute("aria-multiline")).toBe("false")
    // Doubled .pmTitle in the CSS only out-specifies the global .ProseMirror
    // rules if ProseMirror really does append rather than replace the class.
    expect(view.dom.className).toContain("ProseMirror")
    rendered.unmount()
  })

  it("writes a range mark through to the fragment", () => {
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, rendered } = mount(doc, id)

    select(view, 1, 6)
    act(() => {
      runTitleCommand(view, toggleTitleMark("bold", false))
    })

    expect(titleOf(doc, id)).toBe("hello world")
    expect(marksOf(doc, id)).toEqual([{ bold: true, from: 0, to: 5 }])
    rendered.unmount()
  })

  it("replaces a mark with its negation inside a styled row", () => {
    // The regression this exists for: y-prosemirror's equalYTextPText treats a
    // same-count mark swap as no change, so `bold` -> `notBold` never reached
    // the Y.XmlText and the override was lost on every other device.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, rendered } = mount(doc, id)

    select(view, 1, 6)
    act(() => {
      runTitleCommand(view, toggleTitleMark("bold", false))
    })
    act(() => {
      runTitleCommand(view, toggleTitleMark("bold", true))
    })

    expect(marksOf(doc, id)).toEqual([{ bold: false, from: 0, to: 5 }])
    rendered.unmount()
  })

  it("arms storedMarks at a collapsed caret and marks what is typed next", () => {
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello")
    const { view, rendered } = mount(doc, id)

    select(view, 6, 6)
    act(() => {
      runTitleCommand(view, setTitleValueMarks({ color: "var(--color-red)" }))
    })
    // Nothing is in the document yet — the intent lives only in storedMarks.
    expect(marksOf(doc, id)).toBeUndefined()
    expect(titleSelectionAttributes(view)).toEqual({
      color: "var(--color-red)",
    })

    act(() => {
      view.dispatch(view.state.tr.insertText("!", 6, 6))
    })
    expect(titleOf(doc, id)).toBe("hello!")
    expect(marksOf(doc, id)).toEqual([
      { color: "var(--color-red)", from: 5, to: 6 },
    ])
    rendered.unmount()
  })

  it("drops storedMarks when the title is emptied, so retyping is unmarked", () => {
    // prosemirror-state's TextSelection.replace calls ensureMarks with the
    // marks that spanned the deleted range, which is right in a document body
    // and wrong here: clearing a `code` title left the next character
    // monospaced.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello")
    const { view, rendered } = mount(doc, id)

    select(view, 1, 6)
    act(() => {
      runTitleCommand(view, toggleTitleMark("code", false))
    })
    expect(marksOf(doc, id)).toEqual([{ code: true, from: 0, to: 5 }])

    select(view, 1, 6)
    act(() => {
      view.dispatch(view.state.tr.deleteSelection())
    })
    expect(view.state.storedMarks ?? []).toEqual([])

    act(() => {
      view.dispatch(view.state.tr.insertText("xyz"))
    })
    expect(titleOf(doc, id)).toBe("xyz")
    expect(marksOf(doc, id)).toBeUndefined()
    rendered.unmount()
  })

  it("still arms a mark set on an already-empty title", () => {
    // The clearing above must not swallow this: Cmd+B on a blank row, then
    // type, is the whole point of storedMarks.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "")
    const { view, rendered } = mount(doc, id)

    act(() => {
      runTitleCommand(view, toggleTitleMark("code", false))
    })
    act(() => {
      view.dispatch(view.state.tr.insertText("abc"))
    })

    expect(marksOf(doc, id)).toEqual([{ code: true, from: 0, to: 3 }])
    rendered.unmount()
  })

  it("remounts over a non-empty fragment and takes a remote edit", () => {
    // The FATAL finding's guard: with `doc: inline*` a remount throws
    // `el.toArray is not a function` and a remote change throws
    // `Method unimplemented`.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "shipped")
    mount(doc, id).rendered.unmount()
    const { view, rendered } = mount(doc, id)
    expect(view.state.doc.textContent).toBe("shipped")

    const remote = new Y.Doc()
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc))
    const element = getTitlesMap(remote).get(id)!.get(0) as Y.XmlElement
    ;(element.get(0) as Y.XmlText).insert(0, "not ")
    act(() => {
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote))
    })

    expect(view.state.doc.textContent).toBe("not shipped")
    rendered.unmount()
  })

  it("is inert once destroyed", () => {
    // The virtualizer can scroll the active row out from under an open format
    // panel. A command arriving afterwards has to be a no-op, not a crash.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "gone")
    const { view, viewRef, rendered } = mount(doc, id)
    rendered.unmount()

    expect(view.isDestroyed).toBe(true)
    expect(viewRef.current).toBe(null)
    expect(runTitleCommand(view, toggleTitleMark("bold", false))).toBe(false)
    expect(titleSelectionAttributes(view)).toBeUndefined()
    expect(titleOf(doc, id)).toBe("gone")
  })
})

describe("TitleEditor — chords the view must claim", () => {
  // These are all "the view has to answer this itself" cases, and each one was
  // broken by assuming the opposite. prosemirror-view's captureKeyDown returns
  // true for Mod-B/I/Y/Z on its own and the caller then calls preventDefault,
  // so an unclaimed Cmd+Z is a SWALLOWED Cmd+Z: the outline container bails on
  // `e.defaultPrevented` and INSERT_HANDLERS' node.undo never runs. Measured in
  // the live app as six Cmd+Z presses changing nothing. Home and End are the
  // mirror image — left to the browser they scroll the virtualized container
  // instead of moving the caret, and a scroll that takes the active row out of
  // the window destroys this very view mid-edit.

  const managerFor = (doc: Y.Doc) =>
    new Y.UndoManager([getNodesMap(doc), getTitlesMap(doc)], {
      trackedOrigins: new Set([null, ySyncPluginKey]),
    })

  it("claims Cmd+Z and drives the shared undo manager", () => {
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello")
    // Constructed after createNode, so the node's own creation is not on the
    // stack and the undo below can only be the keystroke.
    const undoManager = managerFor(doc)
    const { view, rendered } = mount(doc, id, undoManager)

    act(() => view.dispatch(view.state.tr.insertText("!", 6, 6)))
    expect(titleOf(doc, id)).toBe("hello!")

    expect(press(view, { key: "z", ...MOD })).toBe(true)
    expect(titleOf(doc, id)).toBe("hello")

    expect(press(view, { key: "z", shiftKey: true, ...MOD })).toBe(true)
    expect(titleOf(doc, id)).toBe("hello!")
    rendered.unmount()
  })

  it("does not claim Cmd+Z when it has no manager to drive", () => {
    // Without one there is nothing sensible to do, and claiming it would only
    // stop the chord reaching anything else.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello")
    const { view, rendered } = mount(doc, id)
    expect(press(view, { key: "z", ...MOD })).toBe(false)
    rendered.unmount()
  })

  it("moves the caret on Home and End instead of scrolling", () => {
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, rendered } = mount(doc, id)
    const end = view.state.doc.content.size - 1

    select(view, 4, 4)
    expect(press(view, { key: "End" })).toBe(true)
    expect(view.state.selection.head).toBe(end)
    expect(view.state.selection.empty).toBe(true)

    expect(press(view, { key: "Home" })).toBe(true)
    expect(view.state.selection.head).toBe(1)

    // Shift extends rather than jumping, same as every other text surface.
    select(view, 4, 4)
    expect(press(view, { key: "End", shiftKey: true })).toBe(true)
    expect(view.state.selection.anchor).toBe(4)
    expect(view.state.selection.head).toBe(end)
    rendered.unmount()
  })
})

// Where the pill is positioned is not testable here — jsdom has no layout and
// every rect above is the same 1x1 stub — so none of this asserts geometry.
// What it does assert is the part that fails silently in a browser.
describe("TitleEditor selection toolbar", () => {
  const toolbars = () => document.querySelectorAll('[role="toolbar"]')
  const button = (name: string) =>
    document.querySelector<HTMLElement>(`[role="toolbar"] [aria-label="${name}"]`)!

  // Only the native-shell test below sets it, but leaving `window.ol` behind
  // would silently suppress the pill in every test after it.
  afterEach(() => {
    delete window.ol
  })

  it("appears over a range and goes away when the caret collapses", () => {
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, rendered } = mount(doc, id)
    focus(view)

    select(view, 1, 1)
    expect(toolbars()).toHaveLength(0)

    select(view, 1, 6)
    expect(toolbars()).toHaveLength(1)

    select(view, 3, 3)
    expect(toolbars()).toHaveLength(0)
    rendered.unmount()
  })

  it("cancels mousedown, so the click never blurs the title", () => {
    // The one that fails *silently*: let the mousedown through and the
    // contenteditable blurs, ProseMirror dispatches a selection transaction,
    // and the range the command was going to format is gone before it runs.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, rendered } = mount(doc, id)
    focus(view)
    select(view, 1, 6)

    const fire = (el: Element) =>
      !el.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      )

    for (const name of [
      "Bold",
      "Italic",
      "Strikethrough",
      "Inline code",
      "Colors",
      "Clear formatting",
    ]) {
      expect(fire(button(name)), name).toBe(true)
    }
    rendered.unmount()
  })

  it("toggles a mark on the range and relights its own button", () => {
    // Proves the re-render reaches the pill after its own write. The panel's
    // notifyTitleViewChanged cannot serve this: it is guarded on !docChanged,
    // and a mark write is docChanged.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, rendered } = mount(doc, id)
    focus(view)
    select(view, 1, 6)

    expect(button("Bold").getAttribute("aria-pressed")).toBe("false")
    act(() => {
      button("Bold").click()
    })

    expect(marksOf(doc, id)).toEqual([{ bold: true, from: 0, to: 5 }])
    expect(button("Bold").getAttribute("aria-pressed")).toBe("true")
    rendered.unmount()
  })

  it("erases only the selected range, and the fragment agrees", () => {
    // The fragment, not just the view: a removal that never reaches the
    // Y.XmlText looks correct on screen and is gone on the next remount.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, rendered } = mount(doc, id)
    focus(view)

    select(view, 1, 12)
    act(() => {
      runTitleCommand(view, toggleTitleMark("bold", false))
    })
    select(view, 1, 6)
    act(() => {
      button("Clear formatting").click()
    })

    expect(titleOf(doc, id)).toBe("hello world")
    expect(marksOf(doc, id)).toEqual([{ bold: true, from: 5, to: 11 }])
    rendered.unmount()
  })

  it("shows on the focused view only, with two mounted over one fragment", () => {
    // The note header binds the same fragment as the active row, so this is the
    // real configuration. It is also what stops the architecture being
    // "simplified" back into a titleViewRegistry lookup, which holds one
    // nodeId-keyed slot and could not tell these two apart.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const row = mount(doc, id)
    const header = mount(doc, id)

    focus(row.view)
    select(row.view, 1, 6)
    select(header.view, 1, 6)
    expect(toolbars()).toHaveLength(1)

    focus(header.view)
    expect(toolbars()).toHaveLength(1)

    row.rendered.unmount()
    header.rendered.unmount()
  })

  it("yields to the iOS callout inside the native shell, and only there", () => {
    // On iOS the selection callout IS the formatting surface — it anchors to
    // the same selection rectangle this pill does and, since Stage 2, carries
    // the same verbs (src/titleFormatOwner.ts). Two overlapping toolbars over
    // one range is the collision the whole change exists to remove.
    //
    // Both halves in one test, over one uninterrupted selection, because the
    // suppression is a single `isNative()` clause at
    // SelectionToolbar.tsx:417-418 and the failure to guard against is it
    // hiding the pill in a browser too. Any transaction re-renders the toolbar
    // — TitleEditor's `dispatchTransaction` bumps unconditionally
    // (TitleEditor.tsx:683) — so re-selecting the same range is all it takes to
    // re-ask the question with `window.ol` gone.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    // Set before mount, as the real shell is: `window.ol` is injected before
    // any page script runs (ios/OlApp/WebShell.swift), so `isNative()` never
    // changes value during a page's life and nothing here should depend on it
    // doing so.
    window.ol = { native: true }
    const { view, rendered } = mount(doc, id)
    focus(view)

    select(view, 1, 6)
    expect(toolbars()).toHaveLength(0)

    delete window.ol
    select(view, 1, 6)
    expect(toolbars()).toHaveLength(1)

    rendered.unmount()
  })
})

// The native edit menu's owner slot, exercised through the real component.
//
// What only this file can prove is the WIRING — which mount claims the slot,
// which teardown releases it, and that the two views over one fragment do not
// clear each other's claim. The slot's own rules are src/formatIntent.test.ts
// and the adapter's are src/titleFormatOwner.test.ts.
//
// Ownership is asserted by consequence rather than by inspection, and that is
// deliberate: `runFormatIntent` is the exact path a callout tap takes
// (useNativeShell.ts:89-91), and because the two views hold different
// selections over the same fragment, WHERE the mark lands names which view ran
// it. A getter on the slot would let these tests pass while the routing was
// broken.
//
// Nothing here sees a callout. jsdom has no contenteditable, no UIKit and no
// edit menu, so "focus and blur fire at all" is jsdom's behaviour standing in
// for a real one; the device-side facts are ios/DESIGN-native-edit-menu.md §11
// and the tap checklist in ios/README.md.
describe("TitleEditor and the native format menu", () => {
  // Both ends: the slot is module state, so a leaked owner would be visible to
  // the next test in this file, and a leaked publisher would keep receiving
  // pushes from views mounted by suites that know nothing about it.
  beforeEach(() => {
    resetFormatIntent()
  })
  afterEach(() => {
    resetFormatIntent()
  })

  it("routes a format verb to the focused view, and re-routes when focus moves", () => {
    // The row and the note header bind the same `Y.XmlFragment`
    // (EditorView.tsx:401-410) and either may legitimately own the slot — the
    // header is barred from `titleViewRegistry` but not from this, which is
    // most of the reason this is a second slot rather than a lookup.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const row = mount(doc, id)
    const header = mount(doc, id)

    focus(header.view)
    select(header.view, 7, 12)
    act(() => {
      runFormatIntent("bold")
    })
    expect(marksOf(doc, id)).toEqual([{ bold: true, from: 6, to: 11 }])

    // Re-claim. Focus is the whole signal: it dispatches no transaction, so
    // without the focus listener's claim the verb would keep reaching the
    // header and format a range the user cannot see.
    focus(row.view)
    select(row.view, 1, 6)
    act(() => {
      runFormatIntent("bold")
    })
    expect(marksOf(doc, id)).toEqual([
      { bold: true, from: 0, to: 5 },
      { bold: true, from: 6, to: 11 },
    ])

    row.rendered.unmount()
    header.rendered.unmount()
  })

  it("keeps the header's claim when the row unmounts under it", () => {
    // The identity-checked release, in the configuration that produces it: the
    // header is focused and owns the slot, and clicking a different outline row
    // unmounts the *old row's* view. Its cleanup runs late and must not clear a
    // claim belonging to a view that is still on screen — an unconditional
    // `owner = null` there leaves the callout offering verbs that do nothing at
    // all, with nothing in the UI to say why.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const row = mount(doc, id)
    const header = mount(doc, id)

    focus(row.view)
    select(row.view, 1, 6)
    focus(header.view)
    select(header.view, 7, 12)

    row.rendered.unmount()
    act(() => {
      runFormatIntent("bold")
    })

    // The header's range, and only it: a cleared slot would have written
    // nothing, and a slot still pointing at the destroyed row would have been
    // declined by the owner's own `isDestroyed` guard.
    expect(marksOf(doc, id)).toEqual([{ bold: true, from: 6, to: 11 }])
    header.rendered.unmount()
  })

  it("offers the same five verbs over a range and at a caret", () => {
    // The new contract, asserted through the real component rather than the
    // adapter alone: what the native side is told does not move with the
    // selection. `code` and `clear` are on the caret menu too, where both
    // decline outright (titleCommands.ts:219-221) — two inert rows, taken
    // deliberately over a list that can be stale by the time UIKit reads the
    // cache, because on native there is no other surface a missing verb could
    // be reached from (§6, and `FormatOwner.items` in formatIntent.ts).
    //
    // This is what the old "re-states the menu on every selection change,
    // caret ↔ range" test asserted the opposite of. Kept rather than deleted,
    // because the wiring it exercises is still worth pinning: a selection
    // change reaches `refreshFormatMenu` at all, and the state it produces is
    // byte-identical, which is the property the publisher's dedupe rests on.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { view, rendered } = mount(doc, id)
    focus(view)

    const published: FormatMenuState[] = []
    setFormatPublisher((state) => {
      published.push(state)
    })
    published.length = 0

    const FIVE = ["bold", "italic", "strikethrough", "code", "clear"]

    select(view, 1, 6)
    expect(published.at(-1)?.surface).toBe("title")
    expect(published.at(-1)?.items.map((item) => item.key)).toEqual(FIVE)

    select(view, 3, 3)
    expect(published.at(-1)?.surface).toBe("title")
    expect(published.at(-1)?.items.map((item) => item.key)).toEqual(FIVE)

    // The same payload both times, which is the contract and not an accident of
    // this assertion's shape: identical serializations are what let the
    // publisher's exact-string dedupe collapse a selection change to zero IPC
    // hops (useNativeShell.ts).
    expect(JSON.stringify(published.at(0))).toBe(
      JSON.stringify(published.at(-1)),
    )

    rendered.unmount()
  })

  it("retires the menu when the row leaves insert mode, and re-states it on the way back", () => {
    // Escape is the one transition nothing else in the wiring can observe. It
    // changes mode through `view.setProps` (TitleEditor.tsx:795-798), so it
    // dispatches no transaction, and it does not blur — so neither
    // `dispatchTransaction` nor the focus listeners fire. The sync on the
    // editable effect's early return (TitleEditor.tsx:811) is the whole signal.
    //
    // What its absence costs is a menu, not a document: the owner's own
    // `!view.editable` guard still declines the write (titleFormatOwner.ts:161),
    // which is the second assertion below. But a callout offering five verbs
    // that each silently do nothing is its own defect, and it is the one §6's
    // "degradation is missing, never wrong" promise does not cover.
    //
    // The return leg is asserted as behaviour rather than as a guard, and the
    // distinction is worth writing down because there is a line that looks like
    // it belongs to it: the re-claim on the way back is carried by the selection
    // dispatch at TitleEditor.tsx:822, not by the `syncFormatMenuRef` call five
    // lines later. Deleting that call leaves every assertion here green — the
    // focus listener and the dispatch between them cover every path into insert
    // mode that this suite could construct.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const { viewRef, setMode, rendered } = mountMode(doc, id)
    const view = viewRef.current!
    focus(view)
    select(view, 1, 6)

    const published: FormatMenuState[] = []
    setFormatPublisher((state) => {
      published.push(state)
    })
    expect(published.at(-1)?.surface).toBe("title")
    published.length = 0

    setMode(false)

    expect(published.at(-1)).toEqual({ surface: null, items: [] })
    act(() => {
      runFormatIntent("bold")
    })
    expect(marksOf(doc, id)).toBeUndefined()

    setMode(true)

    expect(published.at(-1)?.surface).toBe("title")
    // Re-selected because re-entering insert mode moves the caret to the end of
    // the title on purpose (TitleEditor.tsx:818-822) — the range the menu was
    // built over before Escape is genuinely gone, and nothing in this feature
    // tries to bring it back (§11 G0.4, and the absent `restoreIfCollapsed`).
    select(view, 1, 6)
    act(() => {
      runFormatIntent("bold")
    })
    expect(marksOf(doc, id)).toEqual([{ bold: true, from: 0, to: 5 }])

    rendered.unmount()
  })

  it("does not let a view that mounts without focus take the claim", () => {
    // The note header's exact configuration — editable, `autoFocus={false}`
    // (NoteHeader.tsx:117) — mounting beside an outline row that is already
    // focused and already owns the slot. The mount-effect sync has to ask
    // `formatOwner.active()` before it claims (TitleEditor.tsx:714-717); a bare
    // `claimFormatOwner` there gives the slot to whichever view mounted most
    // recently, which on a virtualized outline is a race the user can neither
    // see nor influence.
    //
    // Asserted by consequence, like the rest of this suite. The header mounts
    // with a caret at the start of the *same* fragment, so a stolen claim does
    // not throw and does not write anywhere visible — it turns a Bold that
    // should have marked the row's word into a `storedMarks` set on a view
    // nobody is typing in, and the only evidence is the mark that never lands.
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const row = mount(doc, id)
    focus(row.view)
    select(row.view, 1, 6)

    const header = mountMode(doc, id, { autoFocus: false })

    // The precondition the test rests on: mounting the header moved no focus,
    // so the claim can only change if the mount effect took it unasked.
    expect(document.activeElement).toBe(row.view.dom)
    expect(header.viewRef.current).not.toBe(row.view)

    act(() => {
      runFormatIntent("bold")
    })
    expect(marksOf(doc, id)).toEqual([{ bold: true, from: 0, to: 5 }])

    header.rendered.unmount()
    row.rendered.unmount()
  })

  it("re-claims when a remount lands in a host that already has focus", () => {
    // Why the mount effect syncs at all, rather than leaving it to the focus
    // listener and the editable effect.
    //
    // The mount effect's deps include `placeholder`, so a change to it alone
    // rebuilds the view while `editable`, `doc`, `nodeId` and `autoFocus` all
    // stay put and the editable effect never runs. That is not hypothetical:
    // the note header's placeholder is a translated string
    // (NoteHeader.tsx:121), so switching language remounts that view by itself.
    // `EditorView.destroy()` on a `mount:`-style view removes the
    // contenteditable attribute without moving focus, so the successor mounts
    // into a host that is *already* `document.activeElement` and no focus event
    // ever fires — the activeElement assertion below is what distinguishes
    // "the sync is missing" from "jsdom moved focus".
    const doc = new Y.Doc()
    const id = createNode(doc, null, "hello world")
    const viewRef: { current: EditorView | null } = { current: null }
    const element = (placeholder?: string) => (
      <TitleEditor
        doc={doc}
        nodeId={id}
        editable
        handlers={handlers}
        ariaLabel="Item title"
        placeholder={placeholder}
        viewRef={viewRef}
      />
    )

    const rendered = renderWithI18n(element())
    const first = viewRef.current!
    // Explicit rather than leaning on `autoFocus`, which already focused this
    // view in its editable effect: focusing an already-focused host fires no
    // event and changes no claim, so this only pins the precondition the whole
    // test rests on.
    focus(first)
    const published: FormatMenuState[] = []
    setFormatPublisher((state) => {
      published.push(state)
    })
    // Installing the publisher re-states the menu, which is also the proof that
    // the first mount claimed: `autoFocus` defaults to true, so this view took
    // focus in its editable effect.
    expect(published.at(-1)?.surface).toBe("title")
    published.length = 0

    rendered.rerender(element("Untitled"))

    expect(viewRef.current).not.toBe(first)
    expect(document.activeElement).toBe(viewRef.current!.dom)
    // Teardown first — the outgoing view released the slot and said so — then
    // the successor's claim. It is the last state that matters: without the
    // mount-effect sync the sequence ends at `surface: null` while the user is
    // still typing in the title.
    expect(published.at(0)).toEqual({ surface: null, items: [] })
    expect(published.at(-1)?.surface).toBe("title")

    rendered.unmount()
  })
})
