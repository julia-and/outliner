// Must be the very first import to install fake IndexedDB before Dexie loads.
import "fake-indexeddb/auto"

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import * as Y from "yjs"
import * as fflate from "fflate"

// ---------------------------------------------------------------------------
// Same mocks as store.test.ts
// ---------------------------------------------------------------------------

vi.mock("dexie-cloud-addon", () => ({
  default: (db: any) => {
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
  db,
  ensureTitleFragment,
  getNodesMap,
  getTitlesMap,
  titleProjection,
  writeTitleFromMarks,
} from "../store"
import type { NodeRecord, TitleMark } from "../types"
import { exportOutline, importOutlineFromZip } from "./outlineIO"

// ---------------------------------------------------------------------------
// Y.Doc side-maps
//
// fake-indexeddb uses structured clone, which can't clone Y.Doc (contains
// functions). We intercept DB calls to strip Y.Doc objects before storage
// and inject them back on retrieval from these in-memory maps.
// ---------------------------------------------------------------------------

const outlineDocMap = new Map<string, Y.Doc>()
const nodeContentDocMap = new Map<string, Y.Doc>()
const imageMap = new Map<string, any>()

beforeEach(async () => {
  outlineDocMap.clear()
  nodeContentDocMap.clear()
  imageMap.clear()

  await Promise.all([db.outlines.clear(), db.nodeContents.clear()])

  // --- outlines ---
  const origOutlinesAdd = db.outlines.add.bind(db.outlines)
  const origOutlinesGet = db.outlines.get.bind(db.outlines)
  const origOutlinesToArray = db.outlines.toArray.bind(db.outlines)

  vi.spyOn(db.outlines, "add").mockImplementation(async (item: any) => {
    const doc = item.content instanceof Y.Doc ? item.content : new Y.Doc()
    const { content: _c, ...rest } = item
    const key = await origOutlinesAdd(rest as any)
    outlineDocMap.set(rest.id, doc)
    return key
  })

  vi.spyOn(db.outlines, "get").mockImplementation(async (id: any) => {
    const row = await origOutlinesGet(id)
    if (!row) return undefined
    return {
      ...row,
      content: outlineDocMap.get(row.id as string) ?? new Y.Doc(),
    }
  })

  // The importer scans every existing outline's node map to decide whether an
  // archived id is free, so toArray has to hand back the Y.Docs too.
  vi.spyOn(db.outlines, "toArray").mockImplementation((async () => {
    const rows = await origOutlinesToArray()
    return rows.map((row: any) => ({
      ...row,
      content: outlineDocMap.get(row.id as string),
    }))
  }) as any)

  // --- nodeContents put / get ---
  const origNCPut = db.nodeContents.put.bind(db.nodeContents)
  const origNCGet = db.nodeContents.get.bind(db.nodeContents)

  vi.spyOn(db.nodeContents, "put").mockImplementation(async (item: any) => {
    const doc =
      item.content instanceof Y.Doc
        ? item.content
        : (nodeContentDocMap.get(item.nodeId) ?? new Y.Doc())
    nodeContentDocMap.set(item.nodeId, doc)
    const { content: _c, ...rest } = item
    return origNCPut(rest as any)
  })

  vi.spyOn(db.nodeContents, "get").mockImplementation(async (key: any) => {
    const row = await origNCGet(key)
    if (!row) return undefined
    return { ...row, content: nodeContentDocMap.get(row.nodeId) }
  })

  // --- nodeContents where query (used by exportOutline) ---
  vi.spyOn(db.nodeContents, "where").mockImplementation((key: any) => {
    if (key === "nodeId") {
      return {
        anyOf: (ids: string[]) => ({
          toArray: async () =>
            ids
              .filter((id) => nodeContentDocMap.has(id))
              .map((id) => ({
                nodeId: id,
                content: nodeContentDocMap.get(id),
              })),
        }),
      } as any
    }
    return { anyOf: () => ({ toArray: async () => [] }) } as any
  })

  // --- images (Blob can't survive structuredClone with methods intact) ---
  vi.spyOn(db.images, "put").mockImplementation(async (item: any) => {
    imageMap.set(item.id, item)
    return item.id
  })
  vi.spyOn(db.images, "get").mockImplementation(async (id: any) => {
    return imageMap.get(id) ?? undefined
  })
  vi.spyOn(db.images, "bulkGet").mockImplementation(async (ids: any) => {
    return (ids as string[]).map((id) => imageMap.get(id) ?? undefined)
  })
  vi.spyOn(db.images, "count").mockImplementation(async () => imageMap.size)
  vi.spyOn(db.images, "clear").mockImplementation(async () => {
    imageMap.clear()
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface SeedNode {
  id: string
  parentId?: string | null
  title?: string
  order?: number
  collapsed?: boolean
  style?: Record<string, unknown>
  titleMarks?: unknown
}

/**
 * An outline as this build stores it: structure on the record, title in a
 * `Y.XmlFragment` in the sibling map. The exporter reads the fragment, so a
 * helper that wrote `title` onto the record would leave these tests passing
 * against an exporter that had gone blind.
 */
function makeDoc(nodes: SeedNode[]): Y.Doc {
  const doc = new Y.Doc()
  const nodesMap = getNodesMap(doc)
  for (const n of nodes) {
    nodesMap.set(n.id, {
      parentId: n.parentId ?? null,
      order: n.order ?? 0,
      collapsed: n.collapsed ?? false,
      style: (n.style ?? {}) as any,
      data: {},
      createdAt: 1_000,
      modifiedAt: 1_000,
    })
    ensureTitleFragment(doc, n.id)
    writeTitleFromMarks(
      doc,
      n.id,
      n.title ?? "",
      n.titleMarks as TitleMark[] | undefined,
    )
  }
  return doc
}

/**
 * An outline as a build predating the titles map stores it: `title` on the
 * record, no fragment anywhere. Exporting one of these is the case where a
 * naive projection writes an archive full of empty strings.
 */
function makeLegacyDoc(nodes: SeedNode[]): Y.Doc {
  const doc = new Y.Doc()
  const nodesMap = getNodesMap(doc)
  for (const n of nodes) {
    nodesMap.set(n.id, {
      parentId: n.parentId ?? null,
      title: n.title ?? "",
      order: n.order ?? 0,
      collapsed: n.collapsed ?? false,
      style: (n.style ?? {}) as any,
      data: {},
      createdAt: 1_000,
      modifiedAt: 1_000,
      ...(n.titleMarks !== undefined ? { titleMarks: n.titleMarks } : {}),
    } as any)
  }
  return doc
}

/** What the app's snapshot layer builds: record + title from the fragment. */
function snapshot(doc: Y.Doc): Map<string, NodeRecord> {
  const titles = getTitlesMap(doc)
  const out = new Map<string, NodeRecord>()
  getNodesMap(doc).forEach((record, id) => {
    out.set(id, { ...record, ...titleProjection(titles.get(id)) })
  })
  return out
}

function nodesOf(doc: Y.Doc): NodeRecord[] {
  return Array.from(snapshot(doc).values())
}

function firstNode(doc: Y.Doc): NodeRecord {
  return nodesOf(doc)[0]!
}

async function seedOutline(name: string, doc: Y.Doc): Promise<string> {
  const id = crypto.randomUUID()
  // db.outlines.add spy handles Y.Doc → outlineDocMap
  await db.outlines.add({
    id,
    name,
    createdAt: Date.now(),
    content: doc,
  } as any)
  return id
}

// ---------------------------------------------------------------------------
// Round-trip: node fidelity
// ---------------------------------------------------------------------------

describe("round-trip node fidelity", () => {
  it("preserves titles and tree structure", async () => {
    const doc = makeDoc([
      { id: "r1", title: "Root One", order: 0 },
      { id: "r2", title: "Root Two", order: 1 },
      { id: "c1", parentId: "r1", title: "Child One", order: 0 },
      { id: "c2", parentId: "r1", title: "Child Two", order: 1 },
    ])
    const outlineId = await seedOutline("My Outline", doc)

    const zipBytes = await exportOutline(outlineId)
    const importedId = await importOutlineFromZip(zipBytes)

    expect(importedId).not.toBe(outlineId)

    const imported = await db.outlines.get(importedId)
    expect(imported?.name).toBe("My Outline")

    const nodesMap = snapshot(imported!.content)
    expect(nodesMap.size).toBe(4)

    const titles = Array.from(nodesMap.values())
      .map((n) => n.title)
      .sort()
    expect(titles).toEqual(["Child One", "Child Two", "Root One", "Root Two"])

    // Root nodes have null parentId
    const roots = Array.from(nodesMap.values()).filter(
      (n) => n.parentId === null,
    )
    expect(roots.map((n) => n.title).sort()).toEqual(["Root One", "Root Two"])

    // All non-null parentIds point to valid nodes in the imported map
    for (const [, node] of nodesMap.entries()) {
      if (node.parentId !== null) {
        expect(nodesMap.has(node.parentId)).toBe(true)
      }
    }

    // Children of Root One end up under the same parent
    const rootOneId = Array.from(nodesMap.entries()).find(
      ([, n]) => n.title === "Root One",
    )![0]
    const children = Array.from(nodesMap.values()).filter(
      (n) => n.parentId === rootOneId,
    )
    expect(children.map((n) => n.title).sort()).toEqual([
      "Child One",
      "Child Two",
    ])
  })

  it("gives every imported node a title fragment, empty titles included", async () => {
    const doc = makeDoc([
      { id: "a", title: "" },
      { id: "b", title: "Has text" },
    ])
    const outlineId = await seedOutline("Fragments", doc)
    const importedId = await importOutlineFromZip(
      await exportOutline(outlineId),
    )

    const imported = await db.outlines.get(importedId)
    const titles = getTitlesMap(imported!.content)
    expect(titles.size).toBe(2)
    // A node whose title is empty still owns a fragment, or ProseMirror would
    // be the one to create the <title> the first time the row is focused —
    // which is the concurrent-creation hazard the whole spine exists to avoid.
    for (const id of getNodesMap(imported!.content).keys()) {
      expect(titles.get(id)).toBeDefined()
    }
    expect(
      nodesOf(imported!.content)
        .map((n) => n.title)
        .sort(),
    ).toEqual(["", "Has text"])
  })

  it("does not leave a legacy title on the imported record", async () => {
    const doc = makeDoc([{ id: "n1", title: "Fragment only" }])
    const outlineId = await seedOutline("No mirror", doc)
    const importedId = await importOutlineFromZip(
      await exportOutline(outlineId),
    )

    const imported = await db.outlines.get(importedId)
    const [record] = Array.from(getNodesMap(imported!.content).values())
    // The archive carries `title` because the archive is the wire format; the
    // record must not, or two sources of truth diverge on the next edit.
    expect("title" in (record as object)).toBe(false)
    expect("titleMarks" in (record as object)).toBe(false)
  })

  it("preserves styles", async () => {
    const doc = makeDoc([
      {
        id: "n1",
        title: "Styled",
        style: { bold: true, color: "#ff0000", icon: "star" },
      },
    ])
    const outlineId = await seedOutline("Styles", doc)

    const zipBytes = await exportOutline(outlineId)
    const importedId = await importOutlineFromZip(zipBytes)

    const imported = await db.outlines.get(importedId)
    const node = firstNode(imported!.content)

    expect(node.style.bold).toBe(true)
    expect(node.style.color).toBe("#ff0000")
    expect(node.style.icon).toBe("star")
  })

  it("preserves order and collapsed", async () => {
    const doc = makeDoc([{ id: "n1", title: "A", order: 42, collapsed: true }])
    const outlineId = await seedOutline("Fields", doc)

    const zipBytes = await exportOutline(outlineId)
    const importedId = await importOutlineFromZip(zipBytes)

    const imported = await db.outlines.get(importedId)
    const node = firstNode(imported!.content)

    expect(node.order).toBe(42)
    expect(node.collapsed).toBe(true)
  })

  it("remaps node IDs when the source outline is still present", async () => {
    const originalId = "aaaaaaaa-0000-0000-0000-000000000001"
    const doc = makeDoc([{ id: originalId, title: "Node" }])
    const outlineId = await seedOutline("Remap", doc)

    const zipBytes = await exportOutline(outlineId)
    const importedId = await importOutlineFromZip(zipBytes)

    const imported = await db.outlines.get(importedId)
    const nodesMap = getNodesMap(imported!.content)

    // The id is taken by the outline it was exported from, so this is the
    // "import a second copy" case: a shared id would mean a shared body Y.Doc,
    // because db.nodeContents is keyed by node id globally.
    expect(nodesMap.has(originalId)).toBe(false)
    expect(nodesMap.size).toBe(1)
    expect(firstNode(imported!.content).title).toBe("Node")
  })

  it("preserves node IDs when nothing else claims them", async () => {
    const originalId = "aaaaaaaa-0000-0000-0000-000000000002"
    const doc = makeDoc([{ id: originalId, title: "Node" }])
    const outlineId = await seedOutline("Restore", doc)

    const zipBytes = await exportOutline(outlineId)
    // Restoring a backup, not copying an outline: the source is gone.
    await db.outlines.delete(outlineId)
    const importedId = await importOutlineFromZip(zipBytes)

    const imported = await db.outlines.get(importedId)
    const nodesMap = getNodesMap(imported!.content)
    expect(nodesMap.has(originalId)).toBe(true)
    expect(firstNode(imported!.content).title).toBe("Node")
  })

  it("remaps on the second import even when the first preserved", async () => {
    const originalId = "aaaaaaaa-0000-0000-0000-000000000003"
    const outlineId = await seedOutline(
      "Twice",
      makeDoc([{ id: originalId, title: "Node" }]),
    )
    const zipBytes = await exportOutline(outlineId)
    await db.outlines.delete(outlineId)

    const firstId = await importOutlineFromZip(zipBytes)
    const secondId = await importOutlineFromZip(zipBytes)

    const first = await db.outlines.get(firstId)
    const second = await db.outlines.get(secondId)
    expect(getNodesMap(first!.content).has(originalId)).toBe(true)
    // The first import claimed the id; the second must not collide with it.
    expect(getNodesMap(second!.content).has(originalId)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// ZIP structure
// ---------------------------------------------------------------------------

describe("ZIP structure", () => {
  it("manifest contains version, name, createdAt, exportedAt", async () => {
    const doc = makeDoc([{ id: "a", title: "A" }])
    const outlineId = await seedOutline("Manifest Test", doc)

    const zipBytes = await exportOutline(outlineId)
    const unzipped = fflate.unzipSync(zipBytes)
    const manifest = JSON.parse(fflate.strFromU8(unzipped["manifest.json"]))

    // Bumped 1 → 2 when node records gained `titleMarks`, so an older build
    // refuses an archive it would render as plain text.
    expect(manifest.version).toBe(2)
    expect(manifest.name).toBe("Manifest Test")
    expect(typeof manifest.createdAt).toBe("number")
    expect(typeof manifest.exportedAt).toBe("number")
  })

  it("nodes.json contains all node records keyed by original ID", async () => {
    const doc = makeDoc([
      { id: "x", title: "X" },
      { id: "y", title: "Y" },
    ])
    const outlineId = await seedOutline("Nodes JSON", doc)

    const zipBytes = await exportOutline(outlineId)
    const unzipped = fflate.unzipSync(zipBytes)
    const nodes = JSON.parse(fflate.strFromU8(unzipped["nodes.json"]))

    expect(Object.keys(nodes)).toHaveLength(2)
    expect(nodes["x"].title).toBe("X")
    expect(nodes["y"].title).toBe("Y")
  })

  it("includes contents/nodeId for non-empty Y.Doc", async () => {
    const doc = makeDoc([{ id: "n1", title: "Node" }])
    // Seed nodeContents via the mock (put spy handles it)
    const contentDoc = new Y.Doc()
    contentDoc.getText("content").insert(0, "Hello world")
    await db.nodeContents.put({ nodeId: "n1", content: contentDoc } as any)

    const outlineId = await seedOutline("With Content", doc)
    const zipBytes = await exportOutline(outlineId)
    const unzipped = fflate.unzipSync(zipBytes)

    expect(unzipped["contents/n1"]).toBeDefined()
    expect(unzipped["contents/n1"].length).toBeGreaterThan(2)
  })

  it("omits contents/nodeId for empty Y.Doc", async () => {
    const doc = makeDoc([{ id: "n1", title: "Node" }])
    await db.nodeContents.put({ nodeId: "n1", content: new Y.Doc() } as any)

    const outlineId = await seedOutline("Empty Content", doc)
    const zipBytes = await exportOutline(outlineId)
    const unzipped = fflate.unzipSync(zipBytes)

    expect(unzipped["contents/n1"]).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Content round-trip
// ---------------------------------------------------------------------------

describe("content round-trip", () => {
  it("restores rich text content into imported nodes", async () => {
    const doc = makeDoc([{ id: "n1", title: "Has Content" }])

    const contentDoc = new Y.Doc()
    contentDoc.getText("content").insert(0, "Hello world")
    await db.nodeContents.put({ nodeId: "n1", content: contentDoc } as any)

    const outlineId = await seedOutline("Content RT", doc)
    const zipBytes = await exportOutline(outlineId)
    const importedId = await importOutlineFromZip(zipBytes)

    // Find the imported node ID by title
    const imported = await db.outlines.get(importedId)
    const [newNodeId] = Array.from(snapshot(imported!.content).entries()).find(
      ([, n]) => n.title === "Has Content",
    )!

    // The nodeContentDocMap should have the restored content
    const restoredDoc = nodeContentDocMap.get(newNodeId)
    expect(restoredDoc).toBeDefined()
    expect(restoredDoc!.getText("content").toString()).toBe("Hello world")
  })
})

// ---------------------------------------------------------------------------
// Image handling
// ---------------------------------------------------------------------------

const IMG_UUID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
const IMG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02])

async function seedOutlineWithImage(imageUuid: string, imageBytes: Uint8Array) {
  // Seed the image in db
  await db.images.put({
    id: imageUuid,
    blob: new Blob([imageBytes]),
    mimeType: "image/jpeg",
    size: imageBytes.length,
    createdAt: 999_000,
  })

  // Outline with one node whose content references the image
  const doc = makeDoc([{ id: "n1", title: "Image Node" }])
  const contentDoc = new Y.Doc()
  contentDoc.getText("content").insert(0, `![img](ol-image://${imageUuid})`)
  await db.nodeContents.put({ nodeId: "n1", content: contentDoc } as any)

  return seedOutline("Image Outline", doc)
}

describe("image handling", () => {
  it("bundles referenced images into the ZIP", async () => {
    const outlineId = await seedOutlineWithImage(IMG_UUID, IMG_BYTES)
    const zipBytes = await exportOutline(outlineId)
    const unzipped = fflate.unzipSync(zipBytes)

    const imagesMeta = JSON.parse(fflate.strFromU8(unzipped["images.json"]))
    expect(imagesMeta[IMG_UUID]).toBeDefined()
    expect(imagesMeta[IMG_UUID].mimeType).toBe("image/jpeg")
    expect(unzipped[`images/${IMG_UUID}`]).toBeDefined()
    expect(unzipped[`images/${IMG_UUID}`].length).toBe(IMG_BYTES.length)
  })

  it("inserts a new image when UUID is not in db", async () => {
    const outlineId = await seedOutlineWithImage(IMG_UUID, IMG_BYTES)
    const zipBytes = await exportOutline(outlineId)

    // Clear images so they appear "new" on import
    await db.images.clear()
    await importOutlineFromZip(zipBytes)

    const image = await db.images.get(IMG_UUID)
    expect(image).toBeDefined()
    expect(image!.mimeType).toBe("image/jpeg")
  })

  it("does not overwrite an existing image on re-import", async () => {
    const outlineId = await seedOutlineWithImage(IMG_UUID, IMG_BYTES)
    const zipBytes = await exportOutline(outlineId)

    // First import — image was already in db from seedOutlineWithImage
    await importOutlineFromZip(zipBytes)
    // Second import
    await importOutlineFromZip(zipBytes)

    const count = await db.images.count()
    // The outline images plus original — but all share same UUID, so just 1
    expect(count).toBe(1)

    // Original record untouched (createdAt not overwritten)
    const image = await db.images.get(IMG_UUID)
    expect(image!.createdAt).toBe(999_000)
  })

  it("preserves image UUID across export and import (no remapping)", async () => {
    const outlineId = await seedOutlineWithImage(IMG_UUID, IMG_BYTES)
    const zipBytes = await exportOutline(outlineId)

    await db.images.clear()
    const importedId = await importOutlineFromZip(zipBytes)

    // UUID unchanged — image is retrievable by original UUID
    const image = await db.images.get(IMG_UUID)
    expect(image).toBeDefined()

    // The imported node's content still references the original UUID
    const imported = await db.outlines.get(importedId)
    const nodesMap = getNodesMap(imported!.content)
    const [newNodeId] = Array.from(nodesMap.entries())[0]
    const restoredDoc = nodeContentDocMap.get(newNodeId)
    const text = restoredDoc?.getText("content").toString() ?? ""
    expect(text).toContain(IMG_UUID)
  })
})

// ---------------------------------------------------------------------------
// titleMarks
//
// Import writes records and title fragments straight into the doc, bypassing
// createNode, so it is the one path where a hand-edited archive could plant a
// mark that then syncs forever. The marks in the archive are therefore edited
// directly here rather than seeded through makeDoc — writeTitleFromMarks
// normalizes on the way in too, so a seeded archive would already be clean and
// the test would prove nothing about the importer.
// ---------------------------------------------------------------------------

const encode = (s: string) => new Uint8Array(new TextEncoder().encode(s))

/** Rebuild an archive with `nodes.json` replaced. */
function rezip(
  unzipped: fflate.Unzipped,
  nodes: Record<string, unknown>,
): Uint8Array {
  return fflate.zipSync({
    ...unzipped,
    "nodes.json": encode(JSON.stringify(nodes)),
  } as any)
}

async function archiveOf(nodes: SeedNode[], name = "Marks") {
  const outlineId = await seedOutline(name, makeDoc(nodes))
  const zipBytes = await exportOutline(outlineId)
  return {
    outlineId,
    zipBytes,
    unzipped: fflate.unzipSync(zipBytes),
    nodes: JSON.parse(
      fflate.strFromU8(fflate.unzipSync(zipBytes)["nodes.json"]!),
    ) as Record<string, any>,
  }
}

describe("titleMarks through the zip", () => {
  it("round-trips valid marks", async () => {
    const marks = [
      { from: 0, to: 4, bold: true },
      { from: 1, to: 3, color: "var(--color-green)" },
    ]
    const { zipBytes, nodes } = await archiveOf([
      { id: "n1", title: "Root", titleMarks: marks },
    ])

    // The exporter flattens the fragment's delta into runs, so overlapping
    // ranges come back cut into pieces. The rendered result is identical —
    // toSegments consumes both the same way — but the ranges themselves are
    // not the ranges that were written, and asserting range identity across a
    // write/read is the wrong assertion to pin.
    expect(nodes["n1"].title).toBe("Root")
    expect(nodes["n1"].titleMarks).toEqual([
      { bold: true, from: 0, to: 1 },
      { bold: true, color: "var(--color-green)", from: 1, to: 3 },
      { bold: true, from: 3, to: 4 },
    ])

    const importedId = await importOutlineFromZip(zipBytes)
    const imported = await db.outlines.get(importedId)
    const node = firstNode(imported!.content)
    expect(node.title).toBe("Root")
    expect(node.titleMarks).toEqual(nodes["n1"].titleMarks)
  })

  it("does not invent the key for an unformatted node", async () => {
    const { zipBytes, nodes } = await archiveOf(
      [{ id: "n1", title: "Plain" }],
      "Plain",
    )
    expect("titleMarks" in nodes["n1"]).toBe(false)

    const importedId = await importOutlineFromZip(zipBytes)
    const imported = await db.outlines.get(importedId)
    expect("titleMarks" in firstNode(imported!.content)).toBe(false)
  })

  it("normalizes hostile marks on import", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { unzipped, nodes } = await archiveOf(
      [{ id: "n1", title: "Hello" }],
      "Hostile",
    )
    nodes["n1"].titleMarks = [
      { from: 0, to: 2, color: "url(https://evil.example)" },
      { from: 3, to: 9999, bold: true },
      { from: 4, to: 1, italic: true },
      { from: 0, to: 5, fontFamily: "Comic Sans" },
      { from: 0, to: 5, code: true },
    ]

    const importedId = await importOutlineFromZip(rezip(unzipped, nodes))
    const imported = await db.outlines.get(importedId)
    const node = firstNode(imported!.content)

    // The out-of-palette color, the unknown font and the inverted range are
    // gone; the over-long range is clamped to the title.
    expect(node.titleMarks).toEqual([
      { code: true, from: 0, to: 3 },
      { bold: true, code: true, from: 3, to: 5 },
    ])
    expect(warn).toHaveBeenCalled()
  })

  it("clamps an out-of-range mark instead of padding the title with newlines", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { unzipped, nodes } = await archiveOf(
      [{ id: "n1", title: "abc" }],
      "Clamp",
    )
    nodes["n1"].titleMarks = [{ from: 1, to: 99, bold: true }]

    const importedId = await importOutlineFromZip(rezip(unzipped, nodes))
    const imported = await db.outlines.get(importedId)
    const node = firstNode(imported!.content)

    // Y.Text.format(1, 98) on a 3-character text pads to 99 characters with 96
    // newlines. Left unclamped that reaches every device and never washes out.
    expect(node.title).toBe("abc")
    expect(node.title).not.toContain("\n")
    expect(node.titleMarks).toEqual([{ bold: true, from: 1, to: 3 }])
    expect(warn).toHaveBeenCalled()
  })

  it("strips an attribute key that is not a schema mark", async () => {
    const { zipBytes } = await archiveOf([{ id: "n1", title: "Hello" }], "Junk")
    const importedId = await importOutlineFromZip(zipBytes)
    const imported = await db.outlines.get(importedId)
    const [id] = Array.from(getNodesMap(imported!.content).keys())

    // Simulate a foreign writer planting an unknown key AFTER import: the
    // sanitizer the importer runs is the same one, and this is the shape of
    // the failure it prevents — ySyncPlugin answers an unknown attribute key
    // by deleting the entire Y.XmlText on first focus.
    const text = getTitlesMap(imported!.content)
      .get(id!)!
      .get(0) as Y.XmlElement
    const xmlText = text.get(0) as Y.XmlText
    xmlText.format(0, 5, { underline: {} })
    expect(firstNode(imported!.content).title).toBe("Hello")

    const reExportedId = await seedOutline("Junk again", imported!.content)
    const round = await importOutlineFromZip(await exportOutline(reExportedId))
    const back = await db.outlines.get(round)
    expect(firstNode(back!.content).title).toBe("Hello")
    expect("titleMarks" in firstNode(back!.content)).toBe(false)
  })

  it("drops the key entirely when nothing survives", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { unzipped, nodes } = await archiveOf(
      [{ id: "n1", title: "Hi" }],
      "Empty",
    )
    nodes["n1"].titleMarks = [{ from: 9, to: 20, bold: true }]

    const importedId = await importOutlineFromZip(rezip(unzipped, nodes))
    const imported = await db.outlines.get(importedId)
    const node = firstNode(imported!.content)
    expect(node.title).toBe("Hi")
    expect("titleMarks" in node).toBe(false)
    expect(warn).toHaveBeenCalled()
  })

  it("refuses a newer archive but still accepts a version 1 archive", async () => {
    const outlineId = await seedOutline(
      "Ver",
      makeDoc([{ id: "n1", title: "A" }]),
    )
    const unzipped = fflate.unzipSync(await exportOutline(outlineId))

    const rebuild = (version: number) => {
      const manifest = JSON.parse(fflate.strFromU8(unzipped["manifest.json"]))
      manifest.version = version
      return fflate.zipSync({
        ...unzipped,
        "manifest.json": encode(JSON.stringify(manifest)),
      } as any)
    }

    await expect(importOutlineFromZip(rebuild(99))).rejects.toThrow(
      /Unsupported archive version/,
    )
    await expect(importOutlineFromZip(rebuild(1))).resolves.toBeTruthy()
  })
})

// ---------------------------------------------------------------------------
// The exporter reads fragments, not records
// ---------------------------------------------------------------------------

describe("export projects the title fragment", () => {
  it("writes the fragment's text, not a stale record mirror", async () => {
    const doc = makeDoc([{ id: "n1", title: "Original" }])
    const outlineId = await seedOutline("Projection", doc)
    // Edit the title the way the editor does — through the fragment only.
    writeTitleFromMarks(doc, "n1", "Edited in the fragment", undefined)

    const unzipped = fflate.unzipSync(await exportOutline(outlineId))
    const nodes = JSON.parse(fflate.strFromU8(unzipped["nodes.json"]!))
    expect(nodes["n1"].title).toBe("Edited in the fragment")
  })

  it("drops marks that were cleared in the fragment", async () => {
    const doc = makeDoc([
      {
        id: "n1",
        title: "Bolded",
        titleMarks: [{ from: 0, to: 6, bold: true }],
      },
    ])
    const outlineId = await seedOutline("Cleared", doc)
    writeTitleFromMarks(doc, "n1", "Bolded", undefined)

    const unzipped = fflate.unzipSync(await exportOutline(outlineId))
    const nodes = JSON.parse(fflate.strFromU8(unzipped["nodes.json"]!))
    expect("titleMarks" in nodes["n1"]).toBe(false)
  })

  it("still exports titles from an outline this build never opened", async () => {
    // A record written before the titles map existed: `title` on the record,
    // no fragment. Projecting it blind writes an archive of empty strings —
    // silent, total loss of the user's text in the app's only backup format.
    const doc = makeLegacyDoc([
      {
        id: "legacy",
        title: "Written by the old build",
        titleMarks: [{ from: 0, to: 7, bold: true }],
      },
    ])
    const outlineId = await seedOutline("Legacy", doc)

    const unzipped = fflate.unzipSync(await exportOutline(outlineId))
    const nodes = JSON.parse(fflate.strFromU8(unzipped["nodes.json"]!))
    expect(nodes["legacy"].title).toBe("Written by the old build")
    expect(nodes["legacy"].titleMarks).toEqual([{ from: 0, to: 7, bold: true }])
  })
})

// ---------------------------------------------------------------------------
// The migration path, end to end
//
// The users' outlines cross into this build through this function and no
// other. If it is wrong they lose their data, so this asserts the whole thing
// at once rather than one property at a time.
// ---------------------------------------------------------------------------

describe("full round trip", () => {
  const ROOT = "11111111-1111-4111-8111-111111111111"
  const CHILD = "22222222-2222-4222-8222-222222222222"
  const LINKER = "33333333-3333-4333-8333-333333333333"

  async function seedRealisticOutline() {
    const doc = makeDoc([
      { id: ROOT, title: "Release plan", order: 0 },
      {
        id: CHILD,
        parentId: ROOT,
        title: "Ship the release by Friday",
        order: 0,
        titleMarks: [
          { from: 9, to: 16, bold: true },
          { from: 20, to: 26, color: "var(--color-green)", italic: true },
        ],
      },
      {
        id: LINKER,
        parentId: ROOT,
        title: "Notes",
        order: 1,
        style: { bold: true },
      },
    ])

    // A node-link chip: the body serializes to `node://<id>`, and the id is
    // stored raw inside the body's own Y.Doc, which the importer never
    // rewrites. This is the thing a blanket id remap breaks.
    const body = new Y.Doc()
    body.getText("content").insert(0, `See [Release plan](node://${ROOT})`)
    await db.nodeContents.put({ nodeId: LINKER, content: body } as any)

    return seedOutline("Release plan", doc)
  }

  it("preserves titles, marks, ids and node links into a clean database", async () => {
    const outlineId = await seedRealisticOutline()
    const zipBytes = await exportOutline(outlineId)

    // Restoring, not copying: the source outline is gone.
    await db.outlines.delete(outlineId)
    await db.nodeContents.clear()

    const importedId = await importOutlineFromZip(zipBytes)
    const imported = await db.outlines.get(importedId)
    const nodes = snapshot(imported!.content)

    // 1. Ids survive.
    expect([...nodes.keys()].sort()).toEqual([ROOT, CHILD, LINKER].sort())

    // 2. Structure survives.
    expect(nodes.get(ROOT)!.parentId).toBe(null)
    expect(nodes.get(CHILD)!.parentId).toBe(ROOT)
    expect(nodes.get(LINKER)!.parentId).toBe(ROOT)
    expect(nodes.get(LINKER)!.style).toEqual({ bold: true })

    // 3. Titles survive as plain text — not the markup Y.XmlText.toString()
    //    would have handed the exporter.
    expect(nodes.get(CHILD)!.title).toBe("Ship the release by Friday")
    expect(nodes.get(CHILD)!.title).not.toContain("<")

    // 4. Formatting survives, flattened into runs.
    expect(nodes.get(CHILD)!.titleMarks).toEqual([
      { bold: true, from: 9, to: 16 },
      { color: "var(--color-green)", italic: true, from: 20, to: 26 },
    ])

    // 5. Each title is a live fragment, not a string on the record.
    const titles = getTitlesMap(imported!.content)
    for (const id of nodes.keys()) expect(titles.get(id)).toBeDefined()

    // 6. The node-link chip still points at a node that exists.
    const body = nodeContentDocMap.get(LINKER)
    const text = body!.getText("content").toString()
    expect(text).toContain(`node://${ROOT}`)
    const linkedId = /node:\/\/([0-9a-f-]+)/.exec(text)![1]!
    expect(nodes.has(linkedId)).toBe(true)
  })

  it("keeps the second copy separate, at the documented cost of its links", async () => {
    const outlineId = await seedRealisticOutline()
    const zipBytes = await exportOutline(outlineId)

    // The source outline is still here, so this is a copy. Ids must move, or
    // both outlines would share one body Y.Doc per node.
    const importedId = await importOutlineFromZip(zipBytes)
    const imported = await db.outlines.get(importedId)
    const nodes = snapshot(imported!.content)

    expect(nodes.size).toBe(3)
    for (const id of [ROOT, CHILD, LINKER]) expect(nodes.has(id)).toBe(false)

    // Titles and marks still survive the remap in full.
    const child = [...nodes.values()].find((n) => n.title.startsWith("Ship"))!
    expect(child.title).toBe("Ship the release by Friday")
    expect(child.titleMarks).toEqual([
      { bold: true, from: 9, to: 16 },
      { color: "var(--color-green)", italic: true, from: 20, to: 26 },
    ])

    // Accepted ceiling: the chip inside the copied body still names the
    // ORIGINAL id, which is not a node of this outline. Rewriting hrefs inside
    // the content docs is a separate change.
    const [linkerId] = [...nodes.entries()].find(
      ([, n]) => n.title === "Notes",
    )!
    const text = nodeContentDocMap.get(linkerId)!.getText("content").toString()
    expect(text).toContain(`node://${ROOT}`)
    expect(nodes.has(ROOT)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// The archive trust boundary
// ---------------------------------------------------------------------------

describe("importOutlineFromZip — malformed archives", () => {
  function rewriteZip(
    zipBytes: Uint8Array,
    mutate: (unzipped: fflate.Unzipped) => void,
  ): Uint8Array {
    const unzipped = fflate.unzipSync(zipBytes)
    mutate(unzipped)
    return fflate.zipSync(unzipped)
  }

  function withNodes(
    zipBytes: Uint8Array,
    mutate: (nodes: Record<string, unknown>) => void,
  ): Uint8Array {
    return rewriteZip(zipBytes, (unzipped) => {
      const nodes = JSON.parse(new TextDecoder().decode(unzipped["nodes.json"]))
      mutate(nodes)
      unzipped["nodes.json"] = new TextEncoder().encode(JSON.stringify(nodes))
    })
  }

  it("skips a non-object node record instead of aborting the import", async () => {
    // Every other field in that block was already defensively typed;
    // `record.parentId` was the one unguarded read, so a single null entry
    // threw out of the whole import — after createOutline had already run.
    const doc = makeDoc([
      { id: "11111111-1111-4111-8111-111111111111", title: "Good" },
    ])
    const outlineId = await seedOutline("Trust", doc)
    const zipBytes = withNodes(await exportOutline(outlineId), (nodes) => {
      nodes["22222222-2222-4222-8222-222222222222"] = null
      nodes["33333333-3333-4333-8333-333333333333"] = 42
      nodes["44444444-4444-4444-8444-444444444444"] = ["not", "a", "record"]
    })

    const before = (await db.outlines.toArray()).length
    const importedId = await importOutlineFromZip(zipBytes)

    const imported = await db.outlines.get(importedId)
    expect(nodesOf(imported!.content).map((n) => n.title)).toEqual(["Good"])
    expect((await db.outlines.toArray()).length).toBe(before + 1)
  })

  it("re-roots a node whose parent record was malformed", async () => {
    // Dropping the bad entry from idMap too is what makes this land as a root
    // instead of pointing at an id no node in the outline will ever have.
    const doc = makeDoc([
      { id: "11111111-1111-4111-8111-111111111111", title: "Orphan" },
    ])
    const outlineId = await seedOutline("Trust", doc)
    const zipBytes = withNodes(await exportOutline(outlineId), (nodes) => {
      nodes["11111111-1111-4111-8111-111111111111"] = {
        ...(nodes["11111111-1111-4111-8111-111111111111"] as object),
        parentId: "22222222-2222-4222-8222-222222222222",
      }
      nodes["22222222-2222-4222-8222-222222222222"] = null
    })

    const importedId = await importOutlineFromZip(zipBytes)
    const imported = await db.outlines.get(importedId)
    const [record] = nodesOf(imported!.content)
    expect(record!.title).toBe("Orphan")
    expect(record!.parentId).toBeNull()
  })

  it("leaves no orphan outline behind when the import throws", async () => {
    const doc = makeDoc([
      { id: "11111111-1111-4111-8111-111111111111", title: "Good" },
    ])
    const outlineId = await seedOutline("Trust", doc)
    const zipBytes = rewriteZip(await exportOutline(outlineId), (unzipped) => {
      // Not a Yjs update. Y.applyUpdate throws on it, from step 5 — i.e. well
      // after createOutline has written the row.
      unzipped["contents/11111111-1111-4111-8111-111111111111"] = new Uint8Array(
        [255, 255, 255, 255, 255, 255],
      )
    })

    const before = (await db.outlines.toArray()).map((o) => o.id)
    await expect(importOutlineFromZip(zipBytes)).rejects.toThrow()
    expect((await db.outlines.toArray()).map((o) => o.id)).toEqual(before)
  })
})
