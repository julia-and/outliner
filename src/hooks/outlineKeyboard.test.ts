import { describe, it, expect, vi, afterEach } from "vitest"
import * as Y from "yjs"
import { dispatchOutlineKey, OutlineKeyContext } from "./outlineKeyboard"
import { OutletNode, NodeYRecord } from "../types"
import { clearTitleSelection, setTitleSelection } from "../titleSelection"

function makeKeyEvent(
  key: string,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  return new KeyboardEvent("keydown", { key, ...init })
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
    nodeMap: new Map<string, NodeYRecord>(),
    activeId: null,
    idx: -1,
    setActive: vi.fn(),
    setMode: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    originalTitleRef: { current: null },
    ...over,
  }
}

describe("dispatchOutlineKey — nav mode", () => {
  it("nav.down advances to the next visible node", () => {
    const setActive = vi.fn()
    const nodes = [makeOutletNode("a"), makeOutletNode("b"), makeOutletNode("c")]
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
    const map = doc.getMap<NodeYRecord>("nodes")
    map.set("a", {
      parentId: null,
      title: "a",
      order: 0,
      collapsed: false,
      style: {},
      data: {},
    })
    map.set("b", {
      parentId: null,
      title: "b",
      order: 1,
      collapsed: false,
      style: {},
      data: {},
    })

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

    expect(map.get("b")?.parentId).toBe("a")
  })
})

// The format shortcuts are the only consumer of the title selection that can
// fire from either mode, which makes them the place to pin its lifetime: a
// range only exists while the field it was made in is on screen.
describe("dispatchOutlineKey — format over a title selection", () => {
  // Module-level state: leaking it would change what a later test formats.
  afterEach(() => clearTitleSelection())

  const makeDoc = () => {
    const doc = new Y.Doc()
    const map = doc.getMap<NodeYRecord>("nodes")
    map.set("a", {
      parentId: null,
      title: "hello world",
      order: 0,
      collapsed: false,
      style: {},
      data: {},
    })
    return { doc, map }
  }

  const selectIn = (input: HTMLInputElement, from: number, to: number) => {
    input.value = "hello world"
    input.setSelectionRange(from, to)
    setTitleSelection({ nodeId: "a", from, to, title: input.value }, input)
  }

  const bold = (doc: Y.Doc, map: Y.Map<NodeYRecord>) =>
    dispatchOutlineKey(
      makeCtx({
        // Both modifiers: the binding reads metaKey on a Mac and ctrlKey
        // elsewhere, and jsdom reports neither platform reliably.
        e: makeKeyEvent("b", { metaKey: true, ctrlKey: true }),
        doc,
        nodes: [makeOutletNode("a", { title: "hello world" })],
        nodeMap: new Map([["a", map.get("a")!]]),
        activeId: "a",
        idx: 0,
      }),
      "insert",
    )

  it("marks the range while the input is on screen", () => {
    const { doc, map } = makeDoc()
    const input = document.createElement("input")
    document.body.appendChild(input)
    selectIn(input, 0, 5)

    bold(doc, map)

    expect(map.get("a")?.titleMarks).toEqual([{ from: 0, to: 5, bold: true }])
    expect(map.get("a")?.style?.bold).toBeUndefined()
    input.remove()
  })

  it("falls back to the row style once the input is gone", () => {
    // Leaving insert mode unmounts the input, so the range refers to
    // characters nobody can see any more. Formatting it would silently do
    // nothing visible and make row-level bold unreachable on that row.
    const { doc, map } = makeDoc()
    const input = document.createElement("input")
    document.body.appendChild(input)
    selectIn(input, 0, 5)
    input.remove()

    bold(doc, map)

    expect(map.get("a")?.titleMarks).toBeUndefined()
    expect(map.get("a")?.style?.bold).toBe(true)
  })
})
