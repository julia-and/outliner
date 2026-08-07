// Headless guards for the title editor.
//
// jsdom has no contentEditable, no composition and no layout, so keystrokes,
// IME and row-height parity belong in the browser suite. What *is* provable
// here is everything the critics called unprovable: that a view mounts over a
// real Y.XmlFragment at all, that the commands reach the fragment, and that a
// destroyed view is inert. Two of these tests exist because they failed first.

import { describe, expect, it } from "vitest"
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

  function focus(view: EditorView) {
    act(() => {
      view.dom.focus()
    })
  }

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
})
