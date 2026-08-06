// Must be the very first import to install fake IndexedDB before Dexie loads.
import "fake-indexeddb/auto"

import { describe, it, expect, vi } from "vitest"
import * as Y from "yjs"
import {
  yXmlFragmentToProseMirrorRootNode,
  prosemirrorToYXmlFragment,
  ySyncPluginKey,
} from "y-prosemirror"

vi.mock("dexie-cloud-addon", () => ({
  default: (db: { cloud?: unknown }) => {
    db.cloud = { configure: vi.fn() }
  },
}))

vi.mock("y-dexie", () => ({
  default: vi.fn(),
  DexieYProvider: {
    load: vi.fn(() => ({ whenLoaded: Promise.resolve() })),
    release: vi.fn(),
  },
}))

import {
  clearTitleMarks,
  ensureTitleFragment,
  getTitlesMap,
  sanitizeTitleFragment,
  titleOf,
  titleProjection,
  titleSegments,
  titleText,
  writeTitleFromMarks,
} from "./titleFragment"
import { titleSchema, TITLE_MARK_NAMES } from "./titleSchema"
import {
  createNode,
  deleteNode,
  getNodesMap,
  migrateTitles,
  MIGRATION_ORIGIN,
} from "./nodeOps"
import { updateStyleRecursive } from "./styleOps"
import { toSegments } from "./titleMarks"
import type { TitleMark } from "./types"
import { COLOR_PALETTE, PRESETS } from "./utils/palette"

const BLUE = COLOR_PALETTE[8] as string // "var(--color-blue)"
const RED = COLOR_PALETTE[4] as string // "var(--color-red)"

function seed(doc: Y.Doc, id: string, title: string, marks?: TitleMark[]) {
  doc.transact(() => {
    ensureTitleFragment(doc, id)
    writeTitleFromMarks(doc, id, title, marks)
  })
}

// ---------------------------------------------------------------------------
// 1. titleOf reads plain text, never markup
// ---------------------------------------------------------------------------

describe("titleOf", () => {
  it("returns plain text, not the markup toString() gives", () => {
    const doc = new Y.Doc()
    seed(doc, "a", "Ship the release by Friday", [
      { from: 9, to: 16, bold: true },
    ])

    expect(titleOf(doc, "a")).toBe("Ship the release by Friday")

    // The trap this test exists for: toString() is markup, and using it would
    // put tags into search, markdown export, breadcrumbs and the drag ghost.
    const markup = titleText(doc, "a")!.toString()
    expect(markup).toContain("<bold>")
    expect(markup).not.toBe(titleOf(doc, "a"))
  })

  it("is empty for all three missing states", () => {
    const doc = new Y.Doc()
    expect(titleOf(doc, "nope")).toBe("") // no fragment

    getTitlesMap(doc).set("bare", new Y.XmlFragment()) // fragment, no <title>
    expect(titleOf(doc, "bare")).toBe("")

    ensureTitleFragment(doc, "empty") // <title></title>
    expect(titleOf(doc, "empty")).toBe("")
  })

  // Both the writer and the delta reader whitelist colours. Building either
  // set from COLOR_PALETTE dropped every preset colour on the way through the
  // document, so the row rendered uncoloured on the next reload.
  it("round-trips preset colours, which are not COLOR_PALETTE members", () => {
    const doc = new Y.Doc()
    const preset = PRESETS.find((p) => p.color.startsWith("var(--preset-"))!
    const marks: TitleMark[] = [
      {
        from: 0,
        to: 5,
        color: preset.color,
        backgroundColor: preset.backgroundColor,
      },
    ]
    seed(doc, "a", "hello", marks)
    sanitizeTitleFragment(doc, "a")

    expect(titleProjection(getTitlesMap(doc).get("a")).titleMarks).toEqual(
      marks,
    )
  })

  it("survives deleting every character", () => {
    const doc = new Y.Doc()
    seed(doc, "a", "hello")
    const text = titleText(doc, "a")!
    text.delete(0, text.length)
    expect(titleOf(doc, "a")).toBe("")
    // Deleting the text leaves <title></title>, not an empty fragment.
    expect(getTitlesMap(doc).get("a")!.length).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// 2. Clamping — format() pads with newlines past the end of the text
// ---------------------------------------------------------------------------

describe("range clamping", () => {
  it("clamps an out-of-range mark instead of padding with newlines", () => {
    const doc = new Y.Doc()
    // Raw Yjs, to pin the hazard being defended against.
    ensureTitleFragment(doc, "raw")
    const raw = titleText(doc, "raw")!
    raw.insert(0, "abc")
    raw.format(1, 99, { bold: {} })
    expect(titleOf(doc, "raw").length).toBe(100)
    expect(titleOf(doc, "raw")).toContain("\n")

    // The same mark through the setter.
    seed(doc, "a", "abc", [{ from: 1, to: 99, bold: true }])
    expect(titleOf(doc, "a")).toBe("abc")
    expect(titleProjection(getTitlesMap(doc).get("a")).titleMarks).toEqual([
      { from: 1, to: 3, bold: true },
    ])
  })

  it("writes no marks at all for an empty title", () => {
    const doc = new Y.Doc()
    seed(doc, "a", "", [{ from: 0, to: 5, bold: true }])
    expect(titleOf(doc, "a")).toBe("")
    expect(titleText(doc, "a")!.toDelta()).toEqual([])
  })

  it("clearTitleMarks on an empty title is a no-op", () => {
    const doc = new Y.Doc()
    seed(doc, "a", "")
    clearTitleMarks(doc, "a")
    expect(titleOf(doc, "a")).toBe("")
    expect(titleText(doc, "a")!.toDelta()).toEqual([])
  })

  it("clearTitleMarks keeps the text and drops every mark", () => {
    const doc = new Y.Doc()
    seed(doc, "a", "hello world", [
      { from: 0, to: 5, bold: true },
      { from: 6, to: 11, color: BLUE, italic: true },
    ])
    clearTitleMarks(doc, "a")
    expect(titleOf(doc, "a")).toBe("hello world")
    expect(
      titleProjection(getTitlesMap(doc).get("a")).titleMarks,
    ).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// 3. delta <-> TitleMark round-trip
// ---------------------------------------------------------------------------

describe("titleProjection", () => {
  it("round-trips booleans, the false override, values and overlaps", () => {
    const doc = new Y.Doc()
    const title = "abcdefghijklmnopqrst"
    const marks: TitleMark[] = [
      { from: 0, to: 4, bold: true },
      { from: 2, to: 8, color: BLUE },
      { from: 5, to: 7, bold: false },
      { from: 9, to: 12, italic: true, fontFamily: "serif" },
      { from: 13, to: 16, code: true, backgroundColor: RED },
      { from: 17, to: 20, strikethrough: true },
    ]
    seed(doc, "a", title, marks)
    expect(titleOf(doc, "a")).toBe(title)

    // The delta is a FLAT representation, so overlapping marks come back cut
    // into runs rather than as the ranges that were written. What has to
    // survive is what renders — so that is what is asserted.
    const projected = titleProjection(getTitlesMap(doc).get("a")).titleMarks
    expect(toSegments(title, projected)).toEqual(toSegments(title, marks))
    expect(projected).toContainEqual({
      from: 5,
      to: 7,
      bold: false,
      color: BLUE,
    })
    expect(projected).toContainEqual({
      from: 13,
      to: 16,
      code: true,
      backgroundColor: RED,
    })
  })

  it("keeps bold:false out of the same run as bold:true", () => {
    const doc = new Y.Doc()
    seed(doc, "a", "one two", [
      { from: 0, to: 7, bold: true },
      { from: 4, to: 7, bold: false },
    ])
    const delta = titleText(doc, "a")!.toDelta() as {
      insert: string
      attributes?: Record<string, unknown>
    }[]
    const negated = delta.find((run) => run.insert === "two")
    expect(negated?.attributes).toEqual({ notBold: {} })
    expect(titleProjection(getTitlesMap(doc).get("a")).titleMarks).toEqual([
      { from: 0, to: 4, bold: true },
      { from: 4, to: 7, bold: false },
    ])
  })

  it("drops values that are not whitelisted", () => {
    const doc = new Y.Doc()
    seed(doc, "a", "hello")
    const text = titleText(doc, "a")!
    text.format(0, 5, {
      color: { value: "#ff0000" },
      fontFamily: { value: "Comic Sans" },
    })
    expect(
      titleProjection(getTitlesMap(doc).get("a")).titleMarks,
    ).toBeUndefined()
  })

  it("feeds titleSegments, which reproduces the title exactly", () => {
    const doc = new Y.Doc()
    seed(doc, "a", "hello world", [{ from: 6, to: 11, bold: true }])
    const segments = titleSegments(doc, "a")
    expect(segments.map((s) => s.insert).join("")).toBe("hello world")
    expect(segments).toEqual([
      { insert: "hello " },
      { insert: "world", attributes: { bold: true } },
    ])
  })
})

// ---------------------------------------------------------------------------
// 4. The schema vocabulary is the archive vocabulary
// ---------------------------------------------------------------------------

describe("titleSchema", () => {
  it("mounts a non-empty fragment without throwing", () => {
    // The FATAL finding's guard. With `doc: inline*` this throws
    // `TypeError: el.toArray is not a function`, because ySyncPlugin calls
    // toArray() on every fragment child and Y.XmlText has none.
    const doc = new Y.Doc()
    seed(doc, "a", "hello world", [{ from: 0, to: 5, bold: true }])
    const fragment = getTitlesMap(doc).get("a")!
    const root = yXmlFragmentToProseMirrorRootNode(fragment, titleSchema)
    expect(root.textContent).toBe("hello world")
    expect(root.firstChild?.type.name).toBe("title")
    // And again over the same live fragment — a remount.
    expect(() =>
      yXmlFragmentToProseMirrorRootNode(fragment, titleSchema),
    ).not.toThrow()
  })

  it("writes plain, unhashed delta keys from a ProseMirror doc", () => {
    // A mark declaring `excludes: ""` would land in the delta as `hl--fEGSHwE6`
    // and every reader would need yattr2markname. Guards against that.
    const doc = new Y.Doc()
    ensureTitleFragment(doc, "a")
    const marks = titleSchema.marks
    const node = titleSchema.node("doc", null, [
      titleSchema.node("title", null, [
        titleSchema.text("hi", [
          marks.bold.create(),
          marks.color.create({ value: BLUE }),
        ]),
      ]),
    ])
    prosemirrorToYXmlFragment(node, getTitlesMap(doc).get("a"))
    // It reused the pre-created <title> rather than adding a second one.
    expect(getTitlesMap(doc).get("a")!.length).toBe(1)

    const delta = titleText(doc, "a")!.toDelta() as {
      attributes?: Record<string, unknown>
    }[]
    expect(Object.keys(delta[0]?.attributes ?? {}).sort()).toEqual([
      "bold",
      "color",
    ])
    // And it projects straight back into the stored mark vocabulary.
    expect(titleProjection(getTitlesMap(doc).get("a")).titleMarks).toEqual([
      { from: 0, to: 2, bold: true, color: BLUE },
    ])
  })

  it("keeps every mark name in the archive vocabulary", () => {
    expect(TITLE_MARK_NAMES.sort()).toEqual(
      [
        "backgroundColor",
        "bold",
        "code",
        "color",
        "fontFamily",
        "italic",
        "notBold",
        "notItalic",
        "notStrikethrough",
        "strikethrough",
      ].sort(),
    )
  })
})

// ---------------------------------------------------------------------------
// 5. The sanitizer
// ---------------------------------------------------------------------------

describe("sanitizeTitleFragment", () => {
  it("removes an unknown mark and keeps the text mountable", () => {
    const doc = new Y.Doc()
    seed(doc, "a", "hello world", [{ from: 0, to: 5, bold: true }])
    titleText(doc, "a")!.format(6, 5, { underline: {} })

    sanitizeTitleFragment(doc, "a")

    // Without the sanitizer this mount EMPTIES the title, which is the point.
    const root = yXmlFragmentToProseMirrorRootNode(
      getTitlesMap(doc).get("a")!,
      titleSchema,
    )
    expect(root.textContent).toBe("hello world")
    expect(titleOf(doc, "a")).toBe("hello world")
    expect(titleProjection(getTitlesMap(doc).get("a")).titleMarks).toEqual([
      { from: 0, to: 5, bold: true },
    ])
  })

  it("removes a mark whose value fails the whitelist", () => {
    const doc = new Y.Doc()
    seed(doc, "a", "hello")
    titleText(doc, "a")!.format(0, 5, {
      color: { value: "javascript:alert(1)" },
      fontFamily: { value: "Comic Sans" },
    })
    sanitizeTitleFragment(doc, "a")
    expect(titleText(doc, "a")!.toDelta()).toEqual([{ insert: "hello" }])
  })

  it("leaves a clean fragment untouched", () => {
    const doc = new Y.Doc()
    seed(doc, "a", "hello", [{ from: 0, to: 5, bold: true, color: BLUE }])
    const before = titleText(doc, "a")!.toDelta()
    sanitizeTitleFragment(doc, "a")
    expect(titleText(doc, "a")!.toDelta()).toEqual(before)
  })
})

// ---------------------------------------------------------------------------
// 6. Convergence — the whole reason this branch exists
// ---------------------------------------------------------------------------

function sync(a: Y.Doc, b: Y.Doc): void {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)))
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)))
}

describe("concurrent editing", () => {
  it("converges on a concurrent insert and format", () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    seed(a, "n1", "hello world")
    sync(a, b)

    // A types at the end; B bolds a word neither edit touches.
    titleText(a, "n1")!.insert(11, "!")
    titleText(b, "n1")!.format(0, 5, { bold: {} })
    sync(a, b)

    expect(titleOf(a, "n1")).toBe("hello world!")
    expect(titleOf(b, "n1")).toBe(titleOf(a, "n1"))
    expect(titleProjection(getTitlesMap(a).get("n1"))).toEqual(
      titleProjection(getTitlesMap(b).get("n1")),
    )
    expect(titleProjection(getTitlesMap(a).get("n1")).titleMarks).toEqual([
      { from: 0, to: 5, bold: true },
    ])
  })

  it("merges concurrent typing into one <title>", () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    // Pre-created by ensureTitleFragment on one side, then synced: both peers
    // share ONE <title>. If ProseMirror created it, each peer would make its
    // own and the merge throws RangeError out of Y.applyUpdate.
    seed(a, "n1", "")
    sync(a, b)

    titleText(a, "n1")!.insert(0, "alpha")
    titleText(b, "n1")!.insert(0, "beta")
    expect(() => sync(a, b)).not.toThrow()

    expect(getTitlesMap(a).get("n1")!.length).toBe(1)
    expect(titleOf(a, "n1")).toBe(titleOf(b, "n1"))
    expect(titleOf(a, "n1").length).toBe(9)
  })
})

// ---------------------------------------------------------------------------
// 7. Lifecycle: createNode / deleteNode / undo
// ---------------------------------------------------------------------------

describe("node lifecycle", () => {
  it("createNode makes the fragment in the record's transaction", () => {
    const doc = new Y.Doc()
    const id = createNode(doc, null, "Hello", undefined, undefined, undefined, [
      { from: 0, to: 5, bold: true },
    ])
    expect(getNodesMap(doc).get(id)).toBeDefined()
    expect(titleOf(doc, id)).toBe("Hello")
    expect(titleProjection(getTitlesMap(doc).get(id)).titleMarks).toEqual([
      { from: 0, to: 5, bold: true },
    ])
    // No title on the record any more.
    expect(getNodesMap(doc).get(id)).not.toHaveProperty("title")
  })

  it("createNode with no title still leaves a mountable fragment", () => {
    const doc = new Y.Doc()
    const id = createNode(doc, null)
    const fragment = getTitlesMap(doc).get(id)
    expect(fragment).toBeDefined()
    expect(titleText(doc, id)).toBeDefined()
    expect(() =>
      yXmlFragmentToProseMirrorRootNode(fragment!, titleSchema),
    ).not.toThrow()
  })

  it("deleteNode removes the fragments of the whole subtree", () => {
    const doc = new Y.Doc()
    const parent = createNode(doc, null, "parent")
    const child = createNode(doc, parent, "child")
    deleteNode(doc, parent)
    expect(getTitlesMap(doc).has(parent)).toBe(false)
    expect(getTitlesMap(doc).has(child)).toBe(false)
    expect(getNodesMap(doc).size).toBe(0)
  })

  it("undo of a delete restores the node AND its title", () => {
    const doc = new Y.Doc()
    const undoManager = new Y.UndoManager([getNodesMap(doc), getTitlesMap(doc)])
    const id = createNode(doc, null, "Ship it")
    undoManager.stopCapturing()
    deleteNode(doc, id)
    expect(titleOf(doc, id)).toBe("")

    undoManager.undo()
    expect(getNodesMap(doc).get(id)).toBeDefined()
    expect(titleOf(doc, id)).toBe("Ship it")
  })

  it("undo of a keystroke keeps the node (U1)", () => {
    const doc = new Y.Doc()
    const undoManager = new Y.UndoManager(
      [getNodesMap(doc), getTitlesMap(doc)],
      { trackedOrigins: new Set([null, ySyncPluginKey]) },
    )
    const id = createNode(doc, null, "Ship")
    undoManager.stopCapturing()
    // A keystroke, as y-prosemirror writes it.
    doc.transact(() => titleText(doc, id)!.insert(4, " it"), ySyncPluginKey)
    expect(titleOf(doc, id)).toBe("Ship it")

    undoManager.undo()
    expect(getNodesMap(doc).get(id)).toBeDefined()
    expect(titleOf(doc, id)).toBe("Ship")
  })
})

// ---------------------------------------------------------------------------
// 8. Migration
// ---------------------------------------------------------------------------

describe("migrateTitles", () => {
  function legacyDoc(): Y.Doc {
    const doc = new Y.Doc()
    getNodesMap(doc).set("old", {
      parentId: null,
      order: 0,
      collapsed: false,
      style: {},
      data: {},
      createdAt: 1,
      modifiedAt: 1,
      // The pre-fragment shape, as an old build writes it.
      title: "Legacy title",
      titleMarks: [{ from: 0, to: 6, bold: true, color: BLUE }],
    } as never)
    return doc
  }

  it("adopts a record written by an old build", () => {
    const doc = legacyDoc()
    migrateTitles(doc)
    expect(titleOf(doc, "old")).toBe("Legacy title")
    expect(titleProjection(getTitlesMap(doc).get("old")).titleMarks).toEqual([
      { from: 0, to: 6, bold: true, color: BLUE },
    ])
  })

  it("is idempotent — a second pass does not touch the fragment", () => {
    const doc = legacyDoc()
    migrateTitles(doc)
    titleText(doc, "old")!.insert(0, "New ")
    migrateTitles(doc)
    expect(titleOf(doc, "old")).toBe("New Legacy title")
  })

  it("clamps a legacy out-of-range mark", () => {
    const doc = new Y.Doc()
    getNodesMap(doc).set("old", {
      parentId: null,
      order: 0,
      collapsed: false,
      style: {},
      data: {},
      createdAt: 1,
      modifiedAt: 1,
      title: "abc",
      titleMarks: [{ from: 1, to: 99, bold: true }],
    } as never)
    migrateTitles(doc)
    expect(titleOf(doc, "old")).toBe("abc")
  })

  it("cannot be undone", () => {
    const doc = legacyDoc()
    const undoManager = new Y.UndoManager([getNodesMap(doc), getTitlesMap(doc)])
    migrateTitles(doc)
    expect(undoManager.undoStack.length).toBe(0)
    undoManager.undo()
    expect(titleOf(doc, "old")).toBe("Legacy title")
  })

  it("uses an origin the undo manager can be told to ignore", () => {
    const doc = legacyDoc()
    const origins: unknown[] = []
    doc.on("afterTransaction", (tr: Y.Transaction) => origins.push(tr.origin))
    migrateTitles(doc)
    expect(origins).toContain(MIGRATION_ORIGIN)
  })
})

// ---------------------------------------------------------------------------
// 9. Clear formatting reaches the fragment
// ---------------------------------------------------------------------------

describe("updateStyleRecursive with clearMarks", () => {
  it("clears the marks of the node and its descendants", () => {
    const doc = new Y.Doc()
    const parent = createNode(
      doc,
      null,
      "parent",
      undefined,
      undefined,
      undefined,
      [{ from: 0, to: 6, bold: true }],
    )
    const child = createNode(
      doc,
      parent,
      "child",
      undefined,
      undefined,
      undefined,
      [{ from: 0, to: 5, color: BLUE }],
    )
    updateStyleRecursive(doc, parent, { bold: undefined }, { clearMarks: true })
    expect(titleOf(doc, parent)).toBe("parent")
    expect(titleOf(doc, child)).toBe("child")
    expect(
      titleProjection(getTitlesMap(doc).get(parent)).titleMarks,
    ).toBeUndefined()
    expect(
      titleProjection(getTitlesMap(doc).get(child)).titleMarks,
    ).toBeUndefined()
  })
})
