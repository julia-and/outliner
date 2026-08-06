import { describe, it, expect } from "vitest"
import { act, renderHook } from "@testing-library/react"
import * as Y from "yjs"
import { ySyncPluginKey } from "y-prosemirror"
import { useOutline } from "./useOutline"
import { getNodesMap } from "../nodeOps"
import { ensureTitleFragment, titleText } from "../titleFragment"
import { NodeYRecord } from "../types"

// Seed a node the way createNode does, minus its IndexedDB write.
function seed(doc: Y.Doc, id: string, over: Partial<NodeYRecord> = {}): void {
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
    ensureTitleFragment(doc, id)
  })
}

function type(doc: Y.Doc, id: string, text: string, at?: number): void {
  const y = titleText(doc, id)!
  doc.transact(() => y.insert(at ?? y.length, text))
}

// The reason this file exists: the title left the node record and there is no
// string mirror any more, so observing the nodes map alone re-renders nothing
// when a title changes and every title in the app looks frozen.
describe("useOutline — title re-render triggering", () => {
  it("re-renders when a title's text changes", () => {
    const doc = new Y.Doc()
    seed(doc, "a")

    const { result } = renderHook(() => useOutline(doc))
    expect(result.current.nodes[0]?.title).toBe("")

    act(() => type(doc, "a", "hello"))
    expect(result.current.nodes[0]?.title).toBe("hello")

    act(() => type(doc, "a", " world"))
    expect(result.current.nodes[0]?.title).toBe("hello world")
  })

  it("re-renders when only a title's MARKS change", () => {
    // A format carries no text change at all. If the observer keyed on the
    // text it would look like nothing happened and the bold would not appear
    // until the next unrelated keystroke.
    const doc = new Y.Doc()
    seed(doc, "a")
    type(doc, "a", "hello")

    const { result } = renderHook(() => useOutline(doc))
    expect(result.current.nodes[0]?.titleMarks).toBeUndefined()

    act(() => {
      const y = titleText(doc, "a")!
      doc.transact(() => y.format(0, 5, { bold: {} }))
    })

    expect(result.current.nodes[0]?.titleMarks).toEqual([
      { from: 0, to: 5, bold: true },
    ])
  })

  it("re-renders when a fragment is added to the titles map", () => {
    const doc = new Y.Doc()
    seed(doc, "a")
    const { result } = renderHook(() => useOutline(doc))

    act(() => {
      seed(doc, "b", { order: 1 })
      type(doc, "b", "second")
    })

    expect(result.current.nodes.map((n) => n.title)).toEqual(["", "second"])
  })

  it("keeps titleMarks reference-stable for rows that did not change", () => {
    // TitleSegments memoises on [title, marks]. A rebuild that handed every
    // row a fresh marks array would re-cut every visible row's segments on
    // every keystroke anywhere in the outline.
    const doc = new Y.Doc()
    seed(doc, "a", { order: 0 })
    seed(doc, "b", { order: 1 })
    type(doc, "a", "alpha")
    doc.transact(() => titleText(doc, "a")!.format(0, 5, { bold: {} }))

    const { result } = renderHook(() => useOutline(doc))
    const before = result.current.nodes[0]?.titleMarks

    act(() => type(doc, "b", "beta"))

    expect(result.current.nodes[1]?.title).toBe("beta")
    expect(result.current.nodes[0]?.titleMarks).toBe(before)
  })

  it("drops a node's title when the node is deleted", () => {
    const doc = new Y.Doc()
    seed(doc, "a", { order: 0 })
    seed(doc, "b", { order: 1 })
    type(doc, "b", "second")

    const { result } = renderHook(() => useOutline(doc))
    expect(result.current.nodes).toHaveLength(2)

    act(() => {
      doc.transact(() => {
        getNodesMap(doc).delete("b")
        doc.getMap<Y.XmlFragment>("titles").delete("b")
      })
    })

    expect(result.current.nodes).toHaveLength(1)
    expect(result.current.nodeMap.has("b")).toBe(false)
  })
})

describe("useOutline — undo", () => {
  it("undoes a title keystroke written by ProseMirror", async () => {
    // Both UndoManager options are pinned here.
    //
    // Scope: without the titles map nothing about a title is on the stack, and
    // one Cmd+Z jumps past the typing to the previous structural op and
    // deletes the whole node.
    //
    // Origin: y-prosemirror transacts with ySyncPluginKey, which is not in the
    // default trackedOrigins of Set([null, self]) — so every real keystroke,
    // which is the only way a title is ever edited, would go unrecorded.
    const doc = new Y.Doc()
    const { result } = renderHook(() => useOutline(doc))

    act(() => seed(doc, "a"))
    // A separate capture group, so undo cannot merge the typing into the
    // creation and take the node with it.
    act(() => result.current.stopCapturing())
    // `await`, and only for this origin. A ySyncPluginKey transaction is one
    // y-prosemirror opened from its ySyncPlugin view.update, i.e. from inside a
    // React commit, so the snapshot notify for it is coalesced into a
    // microtask — notifying synchronously from there is what tripped React's
    // nested-update limit and unmounted the app. The snapshot itself is still
    // rebuilt synchronously; it is the re-render that lands a tick later.
    await act(async () =>
      doc.transact(
        () => titleText(doc, "a")!.insert(0, "typed"),
        ySyncPluginKey,
      ),
    )

    expect(result.current.nodes[0]?.title).toBe("typed")

    act(() => result.current.handleUndo())

    expect(result.current.nodes).toHaveLength(1)
    expect(result.current.nodes[0]?.title).toBe("")
  })

  it("does not undo the title migration", () => {
    // migrateTitles runs under MIGRATION_ORIGIN, which is deliberately absent
    // from trackedOrigins. v3's in-place migration ran with origin null — the
    // undo manager's default — so one Cmd+Z after opening an outline threw the
    // whole migration away.
    const doc = new Y.Doc()
    doc.getMap<NodeYRecord & { title: string }>("nodes").set("legacy", {
      parentId: null,
      order: 0,
      collapsed: false,
      style: {},
      data: {},
      createdAt: 0,
      modifiedAt: 0,
      title: "written by an old build",
    })

    const { result } = renderHook(() => useOutline(doc))
    expect(result.current.nodes[0]?.title).toBe("written by an old build")

    act(() => result.current.handleUndo())
    act(() => result.current.handleUndo())

    expect(result.current.nodes[0]?.title).toBe("written by an old build")
  })
})
