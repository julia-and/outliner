import * as Y from "yjs"
import * as fflate from "fflate"
import { DexieYProvider } from "y-dexie"
import {
  db,
  getNodesMap,
  createOutline,
  deleteOutline,
  migrateTitles,
} from "../store"
import {
  ensureTitleFragment,
  getTitlesMap,
  sanitizeTitleFragment,
  titleProjection,
  writeTitleFromMarks,
} from "../titleFragment"
import { ArchiveNodeRecord, NodeYRecord, TitleMark } from "../types"

// 1 → 2: node records may carry `titleMarks`. A version 1 archive simply has
// none, so it still imports; a version this build does not know about is
// refused rather than rendered wrong.
//
// Deliberately still 2 now that titles live in `Y.XmlFragment`s: `nodes.json`
// is byte-identical to what the pre-fragment build wrote, because
// `titleProjection` flattens the fragment back into exactly `title` +
// `titleMarks`. That vocabulary is closed on both sides — the schema's mark
// names ARE the `MarkAttributes` keys — so the delta carries no information
// the archive cannot already express, and keeping the version means a build
// that predates this branch can still read an archive it writes.
const MANIFEST_VERSION = 2

interface Manifest {
  version: number
  name: string
  createdAt: number
  exportedAt: number
}

interface ImagesMeta {
  [uuid: string]: { mimeType: string }
}

export async function exportOutline(outlineId: string): Promise<Uint8Array> {
  // 1. Load outline row
  const outline = await db.outlines.get(outlineId)
  if (!outline) throw new Error("Outline not found")

  // 2. Load Y.Doc, extract nodes
  const doc = outline.content
  const provider = DexieYProvider.load(doc)
  await provider.whenLoaded

  // Adopt any node whose title is still a legacy field on the record before
  // reading the fragments. Without this, exporting an outline that has not yet
  // been opened in this build writes an archive in which every title is the
  // empty string — silent, total loss of the user's text in the app's only
  // backup format. `migrateTitles` is idempotent and gated on `titles.has(id)`,
  // so it is a no-op for an outline that has already been through it.
  migrateTitles(doc)

  const nodesMap = getNodesMap(doc)
  const titles = getTitlesMap(doc)
  const nodes: Record<string, ArchiveNodeRecord> = {}
  const nodeIds: string[] = []
  nodesMap.forEach((record, id) => {
    const projection = titleProjection(titles.get(id))
    // The record may still carry the legacy `title`/`titleMarks` that the
    // migration deliberately leaves in place. The fragment is the truth, so
    // the projection overwrites `title` and an absent `titleMarks` has to be
    // deleted rather than left to show through the spread — otherwise marks
    // cleared in this build would come back to life on export.
    const archived: ArchiveNodeRecord = { ...record, ...projection }
    if (!projection.titleMarks) delete archived.titleMarks
    nodes[id] = archived
    nodeIds.push(id)
  })

  DexieYProvider.release(doc)

  // 3. Load node content docs and encode
  const contentEntries: Record<string, Uint8Array> = {}
  if (nodeIds.length > 0) {
    const contentRows = await db.nodeContents
      .where("nodeId")
      .anyOf(nodeIds)
      .toArray()
    for (const row of contentRows) {
      if (!row.content) continue
      const encoded = new Uint8Array(Y.encodeStateAsUpdate(row.content))
      if (encoded.length > 2) {
        contentEntries[`contents/${row.nodeId}`] = encoded
      }
    }
  }

  // 4. Scan content bytes for ol-image:// UUIDs
  const imageUuids = new Set<string>()
  const uuidPattern =
    /ol-image:\/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g
  for (const encoded of Object.values(contentEntries)) {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(encoded)
    for (const match of text.matchAll(uuidPattern)) {
      if (match[1]) imageUuids.add(match[1])
    }
  }

  // 5. Load images
  const imagesMeta: ImagesMeta = {}
  const imageEntries: Record<string, Uint8Array> = {}
  if (imageUuids.size > 0) {
    const imageRows = await db.images.bulkGet([...imageUuids])
    for (const imageRow of imageRows) {
      if (!imageRow) continue
      imagesMeta[imageRow.id] = { mimeType: imageRow.mimeType }
      const buf = await imageRow.blob.arrayBuffer()
      imageEntries[`images/${imageRow.id}`] = new Uint8Array(buf)
    }
  }

  // 6. Build and return ZIP
  const manifest: Manifest = {
    version: MANIFEST_VERSION,
    name: outline.name,
    createdAt: outline.createdAt,
    exportedAt: Date.now(),
  }

  // Use new Uint8Array(TextEncoder result) so the value is an instance of the
  // local Uint8Array class, which passes fflate's internal `instanceof` check.
  const toU8 = (s: string) => new Uint8Array(new TextEncoder().encode(s))
  const files: fflate.Zippable = {
    "manifest.json": toU8(JSON.stringify(manifest)),
    "nodes.json": toU8(JSON.stringify(nodes)),
    "images.json": toU8(JSON.stringify(imagesMeta)),
    ...contentEntries,
    ...imageEntries,
  }

  return fflate.zipSync(files)
}

/**
 * Every node id this database already uses.
 *
 * Two sources, because neither alone is complete: `db.nodeContents` holds a row
 * for every node ever created (`createNode` claims one) but a failed
 * fire-and-forget put leaves a gap, and the outline docs hold the authoritative
 * node maps but say nothing about bodies whose node has since been deleted —
 * and those rows are exactly the ones a preserved id would silently adopt.
 *
 * This loads every outline doc, which is the one place in the app that does.
 * It is an explicit, once-per-import user action; the alternative is guessing
 * about collisions in the path where guessing wrong costs the user their data.
 */
async function takenNodeIds(): Promise<Set<string>> {
  const taken = new Set<string>()
  for (const key of await db.nodeContents.toCollection().primaryKeys()) {
    if (typeof key === "string") taken.add(key)
  }
  for (const row of await db.outlines.toArray()) {
    const doc = row.content
    if (!doc) continue
    const provider = DexieYProvider.load(doc)
    await provider.whenLoaded
    for (const id of getNodesMap(doc).keys()) taken.add(id)
    DexieYProvider.release(doc)
  }
  return taken
}

/**
 * `nodes.json` is arbitrary attacker- or corruption-supplied JSON. `null`,
 * `42` and `["a"]` are all valid there and none of them has a `parentId`.
 */
function isArchiveRecord(record: unknown): record is Partial<ArchiveNodeRecord> {
  return typeof record === "object" && record !== null && !Array.isArray(record)
}

export async function importOutlineFromZip(
  zipBytes: Uint8Array,
): Promise<string> {
  // 1. Unzip and parse
  const unzipped = fflate.unzipSync(zipBytes)
  const dec = new TextDecoder()
  const manifest: Manifest = JSON.parse(dec.decode(unzipped["manifest.json"]))
  if (
    typeof manifest.version === "number" &&
    manifest.version > MANIFEST_VERSION
  ) {
    throw new Error(
      `Unsupported archive version ${manifest.version} (this build reads up to ${MANIFEST_VERSION})`,
    )
  }
  const nodes: Record<string, Partial<ArchiveNodeRecord>> = JSON.parse(
    dec.decode(unzipped["nodes.json"]),
  )
  const imagesMeta: ImagesMeta = unzipped["images.json"]
    ? JSON.parse(dec.decode(unzipped["images.json"]))
    : {}

  // 2. Build the node ID map: keep the archived id when it is free, mint a new
  //    one when it is taken.
  //
  //    Keeping it is what makes an archive a restore rather than a copy: a
  //    `node://<id>` chip inside another node's body is stored as a raw id in
  //    that node's content Y.Doc, which the importer never rewrites, so a
  //    blanket remap leaves every cross-link in the outline pointing at an id
  //    that no longer exists.
  //
  //    Remapping when the id is taken is not a nicety either. `db.nodeContents`
  //    is keyed by node id GLOBALLY, so two nodes sharing an id share one body
  //    Y.Doc; and `Y.applyUpdate` into a doc that already has content is a
  //    merge, not a restore, so re-importing a backup over the live outline
  //    would union the two texts. Both are silent. `takenNodeIds` is what keeps
  //    "import a second copy" on the old, safe path.
  //    Entries that are not objects are dropped here rather than at the write
  //    below, and dropped from `idMap` too: a surviving child whose parent was
  //    dropped then resolves `idMap.get(parentId) ?? null` to null and imports
  //    as a root, instead of pointing at an id no node will ever have.
  const taken = await takenNodeIds()
  const idMap = new Map<string, string>()
  for (const [oldId, record] of Object.entries(nodes)) {
    if (!isArchiveRecord(record)) continue
    idMap.set(oldId, taken.has(oldId) ? crypto.randomUUID() : oldId)
  }

  // 3. Image deduplication — preserve UUIDs, skip if already present
  for (const [uuid, meta] of Object.entries(imagesMeta)) {
    const existing = await db.images.get(uuid)
    if (!existing) {
      const bytes = unzipped[`images/${uuid}`]
      if (bytes) {
        const blob = new Blob([bytes.buffer as ArrayBuffer], {
          type: meta.mimeType,
        })
        await db.images.put({
          id: uuid,
          blob,
          mimeType: meta.mimeType,
          size: bytes.length,
          createdAt: Date.now(),
        })
      }
    }
  }

  // 4. Create outline and populate nodes
  const outlineId = await createOutline(manifest.name)
  try {
    await populateOutline(outlineId, nodes, idMap, unzipped)
  } catch (error) {
    // The outline row exists from the line above. Anything that throws below
    // it — a corrupt record, a bad content update — would otherwise strand an
    // empty outline in the switcher that the user has to find and delete by
    // hand, on top of an import that reported failure.
    await deleteOutline(outlineId)
    throw error
  }

  return outlineId
}

async function populateOutline(
  outlineId: string,
  nodes: Record<string, Partial<ArchiveNodeRecord>>,
  idMap: Map<string, string>,
  unzipped: fflate.Unzipped,
): Promise<void> {
  const outline = await db.outlines.get(outlineId)
  if (!outline) throw new Error("Failed to get outline after creation")

  const outlineDoc = outline.content
  const outlineProvider = DexieYProvider.load(outlineDoc)
  await outlineProvider.whenLoaded

  const nodesMap = getNodesMap(outlineDoc)
  const now = Date.now()
  outlineDoc.transact(() => {
    for (const [oldId, record] of Object.entries(nodes)) {
      // Every other field in this block is already defensively typed; without
      // this line `record.parentId` was the one unguarded read on the archive's
      // trust boundary, and a single `null` entry in nodes.json threw out of
      // the whole import — after the outline row had already been created.
      const newId = idMap.get(oldId)
      if (!newId || !isArchiveRecord(record)) continue
      const newParentId = record.parentId
        ? (idMap.get(record.parentId) ?? null)
        : null
      // Built field by field rather than spread: this write bypasses
      // createNode, so it is the one path where a hand-edited or corrupt
      // archive reaches the document, and `title`/`titleMarks` must NOT land
      // on the record — the fragment below is where a title lives now.
      const next: NodeYRecord = {
        parentId: newParentId,
        order: typeof record.order === "number" ? record.order : 0,
        collapsed: record.collapsed === true,
        style:
          record.style && typeof record.style === "object" ? record.style : {},
        data: record.data && typeof record.data === "object" ? record.data : {},
        createdAt:
          typeof record.createdAt === "number" ? record.createdAt : now,
        modifiedAt:
          typeof record.modifiedAt === "number" ? record.modifiedAt : now,
      }
      nodesMap.set(newId, next)
      // Same transaction as the record: undo across an import is not
      // meaningful, but a half-applied node with no fragment is.
      ensureTitleFragment(outlineDoc, newId)
      const title = typeof record.title === "string" ? record.title : ""
      // writeTitleFromMarks runs `normalize` before it formats anything, which
      // is the archive's trust boundary AND the clamp. Y.Text.format PADS WITH
      // NEWLINES past the end of the text — an out-of-range mark from a
      // hand-edited archive would otherwise inject dozens of "\n" into the
      // title, on every device, forever.
      writeTitleFromMarks(
        outlineDoc,
        newId,
        title,
        record.titleMarks as TitleMark[] | undefined,
      )
      // normalize whitelists mark VALUES; the sanitizer catches an attribute
      // KEY that is not a schema mark, which ySyncPlugin would answer by
      // deleting the whole title on first focus.
      sanitizeTitleFragment(outlineDoc, newId)
    }
  })

  DexieYProvider.release(outlineDoc)

  // 5. Restore node content docs
  for (const [path, encoded] of Object.entries(unzipped)) {
    if (!path.startsWith("contents/")) continue
    const oldNodeId = path.slice("contents/".length)
    const newNodeId = idMap.get(oldNodeId)
    if (!newNodeId) continue

    await db.nodeContents.put({ nodeId: newNodeId })
    const row = await db.nodeContents.get(newNodeId)
    if (!row?.content) continue

    const contentDoc = row.content
    const contentProvider = DexieYProvider.load(contentDoc)
    await contentProvider.whenLoaded
    Y.applyUpdate(contentDoc, encoded)
    DexieYProvider.release(contentDoc)
  }
}
