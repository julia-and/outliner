import { describe, it, expect, vi } from "vitest"
import * as Y from "yjs"
import { dispatchOutlineKey, OutlineKeyContext } from "./outlineKeyboard"
import { OutletNode, NodeRecord, NodeYRecord } from "../types"
import { getNodesMap } from "../nodeOps"
import { titleOf, writeTitleFromMarks } from "../titleFragment"

function makeKeyEvent(
  key: string,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  return new KeyboardEvent("keydown", { key, ...init })
}

// Both modifiers on every chord: the binding reads metaKey on a Mac and
// ctrlKey elsewhere, and jsdom does not report a platform reliably.
function makeChord(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  return makeKeyEvent(key, { metaKey: true, ctrlKey: true, ...init })
}

function makeOutletNode(
  id: string,
  partial: Partial<OutletNode> = {},
): OutletNode {
  return {
    id,
    parentId: null,
    title: id,
    depth: 0,
    style: {},
    collapsed: false,
    hasChildren: false,
    data: {},
    ...partial,
  }
}

function makeCtx(over: Partial<OutlineKeyContext>): OutlineKeyContext {
  return {
    e: makeKeyEvent("ArrowDown"),
    doc: new Y.Doc(),
    nodes: [],
    nodeMap: new Map<string, NodeRecord>(),
    activeId: null,
    idx: -1,
    setActive: vi.fn(),
    setMode: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    ...over,
  }
}

// A node record plus its title fragment, the way createNode writes them —
// without createNode's IndexedDB write.
function seed(
  doc: Y.Doc,
  id: string,
  over: Partial<NodeYRecord> = {},
  title = id,
): void {
  doc.transact(() => {
    getNodesMap(doc).set(id, {
      parentId: null,
      order: 0,
      collapsed: false,
      style: {},
      data: {},
      createdAt: 0,
      modifiedAt: 0,
      ...over,
    })
    writeTitleFromMarks(doc, id, title, undefined)
  })
}

function snapshot(doc: Y.Doc): Map<string, NodeRecord> {
  const out = new Map<string, NodeRecord>()
  for (const [id, record] of getNodesMap(doc).entries()) {
    out.set(id, { ...record, title: titleOf(doc, id) })
  }
  return out
}

describe("dispatchOutlineKey — nav mode", () => {
  it("nav.down advances to the next visible node", () => {
    const setActive = vi.fn()
    const nodes = [
      makeOutletNode("a"),
      makeOutletNode("b"),
      makeOutletNode("c"),
    ]
    dispatchOutlineKey(
      makeCtx({
        e: makeKeyEvent("ArrowDown"),
        nodes,
        activeId: "a",
        idx: 0,
        setActive,
      }),
      "nav",
    )
    expect(setActive).toHaveBeenCalledExactlyOnceWith("b")
  })

  it("nav.up at the top is a no-op (no setActive call)", () => {
    const setActive = vi.fn()
    const nodes = [makeOutletNode("a"), makeOutletNode("b")]
    dispatchOutlineKey(
      makeCtx({
        e: makeKeyEvent("ArrowUp"),
        nodes,
        activeId: "a",
        idx: 0,
        setActive,
      }),
      "nav",
    )
    expect(setActive).not.toHaveBeenCalled()
  })

  it("Tab indents the active node via the hardcoded alias", () => {
    // Indent requires the node + its preceding sibling to exist in the doc.
    const doc = new Y.Doc()
    seed(doc, "a", { order: 0 })
    seed(doc, "b", { order: 1 })

    dispatchOutlineKey(
      makeCtx({
        e: makeKeyEvent("Tab"),
        doc,
        nodes: [makeOutletNode("a"), makeOutletNode("b")],
        activeId: "b",
        idx: 1,
      }),
      "nav",
    )

    expect(getNodesMap(doc).get("b")?.parentId).toBe("a")
  })
})

// Cmd+Z was registered in NAV_HANDLERS only, so in insert mode it fell through
// to the browser's native contentEditable undo — which mutates the DOM out of
// band and desyncs ProseMirror from the Y.Doc. These pin the fix, and the redo
// case doubles as the regression test for `matchesBinding`: the browser
// reports Cmd+Shift+Z as key "Z", so an exact comparison never matched it.
describe("dispatchOutlineKey — undo in insert mode", () => {
  it("Cmd+Z undoes while the user is editing a title", () => {
    const undo = vi.fn()
    dispatchOutlineKey(
      makeCtx({ e: makeChord("z"), activeId: "a", idx: 0, undo }),
      "insert",
    )
    expect(undo).toHaveBeenCalledOnce()
  })

  it("Cmd+Shift+Z redoes, despite arriving as an uppercase key", () => {
    const redo = vi.fn()
    const undo = vi.fn()
    dispatchOutlineKey(
      makeCtx({
        e: makeChord("Z", { shiftKey: true }),
        activeId: "a",
        idx: 0,
        undo,
        redo,
      }),
      "insert",
    )
    expect(redo).toHaveBeenCalledOnce()
    expect(undo).not.toHaveBeenCalled()
  })

  it("Cmd+Z still undoes in nav mode", () => {
    const undo = vi.fn()
    dispatchOutlineKey(
      makeCtx({ e: makeChord("z"), activeId: "a", idx: 0, undo }),
      "nav",
    )
    expect(undo).toHaveBeenCalledOnce()
  })
})

describe("dispatchOutlineKey — insert mode", () => {
  it("Escape leaves insert mode and does not touch the title", () => {
    // Deliberate behaviour change. The title is a shared Y.XmlFragment, so a
    // "restore the old text" would be a new forward edit that clobbers what a
    // second device typed into the same row. Nothing is snapshotted, so there
    // is nothing to write back.
    const doc = new Y.Doc()
    seed(doc, "a", {}, "edited by me")
    const setMode = vi.fn()

    dispatchOutlineKey(
      makeCtx({
        e: makeKeyEvent("Escape"),
        doc,
        nodes: [makeOutletNode("a", { title: "edited by me" })],
        nodeMap: snapshot(doc),
        activeId: "a",
        idx: 0,
        setMode,
      }),
      "insert",
    )

    expect(setMode).toHaveBeenCalledExactlyOnceWith("nav")
    expect(titleOf(doc, "a")).toBe("edited by me")
  })

  it("Enter leaves insert mode without a second write", () => {
    const doc = new Y.Doc()
    seed(doc, "a", {}, "hello")
    const setMode = vi.fn()

    dispatchOutlineKey(
      makeCtx({
        e: makeKeyEvent("Enter"),
        doc,
        nodes: [makeOutletNode("a", { title: "hello" })],
        nodeMap: snapshot(doc),
        activeId: "a",
        idx: 0,
        setMode,
      }),
      "insert",
    )

    expect(setMode).toHaveBeenCalledExactlyOnceWith("nav")
    expect(titleOf(doc, "a")).toBe("hello")
  })

  it("the date chords are claimed, not handed to the browser", () => {
    // The title view's keymap inserts at the caret. Here there is no view, so
    // the handler is a no-op — but it must still preventDefault, or the chord
    // reaches the browser.
    const e = makeChord("D", { shiftKey: true })
    const prevented = vi.spyOn(e, "preventDefault")
    dispatchOutlineKey(makeCtx({ e, activeId: "a", idx: 0 }), "insert")
    expect(prevented).toHaveBeenCalledOnce()
  })
})

// With no view mounted there is no caret and no storedMarks, so a format chord
// has nothing to hang a range mark on. Falling back to the row's NodeStyle is
// the only thing left that the user can see.
describe("dispatchOutlineKey — format with no title view", () => {
  const boldCtx = (doc: Y.Doc, mode: "nav" | "insert") =>
    dispatchOutlineKey(
      makeCtx({
        e: makeChord("b"),
        doc,
        nodes: [makeOutletNode("a", { title: "hello world" })],
        nodeMap: snapshot(doc),
        activeId: "a",
        idx: 0,
      }),
      mode,
    )

  it("toggles the row style in insert mode", () => {
    const doc = new Y.Doc()
    seed(doc, "a", {}, "hello world")

    boldCtx(doc, "insert")

    expect(getNodesMap(doc).get("a")?.style?.bold).toBe(true)
  })

  it("toggles the row style off again", () => {
    const doc = new Y.Doc()
    seed(doc, "a", { style: { bold: true } }, "hello world")

    boldCtx(doc, "nav")

    expect(getNodesMap(doc).get("a")?.style?.bold).toBe(false)
  })

  it("format.code is a no-op — NodeStyle has no code field", () => {
    const doc = new Y.Doc()
    seed(doc, "a", {}, "hello world")

    dispatchOutlineKey(
      makeCtx({
        e: makeChord("e"),
        doc,
        nodes: [makeOutletNode("a", { title: "hello world" })],
        nodeMap: snapshot(doc),
        activeId: "a",
        idx: 0,
      }),
      "insert",
    )

    expect(getNodesMap(doc).get("a")?.style).toEqual({})
  })
})
