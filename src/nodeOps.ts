import * as Y from "yjs"
import { NodeRecord, NodeYRecord, TitleMark } from "./types"
import { db } from "./db"
import {
  ensureTitleFragment,
  getTitlesMap,
  sanitizeTitleFragment,
  writeTitleFromMarks,
} from "./titleFragment"
import type { ClipboardPayload, ClipboardNode } from "./utils/clipboard"

export function getNodesMap(doc: Y.Doc): Y.Map<NodeYRecord> {
  return doc.getMap<NodeYRecord>("nodes")
}

function getSortedSiblings(
  nodesMap: Y.Map<NodeYRecord>,
  parentId: string | null,
): [string, NodeYRecord][] {
  return Array.from(nodesMap.entries())
    .filter(([, n]) => n.parentId === parentId)
    .sort(([, a], [, b]) => a.order - b.order)
}

// --- Pending template content ---
// Template content for newly created nodes, consumed exactly once by the
// Editor component when it mounts for that nodeId.
const pendingNodeContent = new Map<string, string>()

export function consumePendingNodeContent(nodeId: string): string | undefined {
  const content = pendingNodeContent.get(nodeId)
  pendingNodeContent.delete(nodeId)
  return content
}

// --- Node mutations (synchronous) ---

export function createNode(
  doc: Y.Doc,
  parentId: string | null,
  title = "",
  id?: string,
  order?: number,
  templateContent?: string,
  titleMarks?: TitleMark[],
): string {
  const nodesMap = getNodesMap(doc)
  const newId = id ?? crypto.randomUUID()
  const siblings = getSortedSiblings(nodesMap, parentId)
  const lastSibling = siblings.at(-1)
  const nodeOrder = order ?? (lastSibling ? lastSibling[1].order + 1 : 0)
  const now = Date.now()
  const record: NodeYRecord = {
    parentId,
    order: nodeOrder,
    collapsed: false,
    style: {},
    data: {},
    createdAt: now,
    modifiedAt: now,
  }
  // One transaction for the record and its title fragment. Two would let undo
  // put the node back without a title, or leave a fragment with no node.
  // ensureTitleFragment is called here and in the migration/import path, and
  // nowhere else — ProseMirror must never be the creator of the <title>.
  doc.transact(() => {
    nodesMap.set(newId, record)
    ensureTitleFragment(doc, newId)
    if (title.length > 0 || titleMarks) {
      writeTitleFromMarks(doc, newId, title, titleMarks)
    }
  })
  // Ensure nodeContents entry exists for the editor (fire-and-forget)
  db.nodeContents.put({ nodeId: newId }).catch(console.error)
  if (templateContent) pendingNodeContent.set(newId, templateContent)
  return newId
}

export function deleteNode(doc: Y.Doc, id: string): void {
  const nodesMap = getNodesMap(doc)
  const titlesMap = getTitlesMap(doc)
  doc.transact(() => {
    // `seen` is not defensive programming: `parentId` is a plain LWW field on a
    // whole-record write, so two peers each dragging the other's node into it
    // produce A.parent = B and B.parent = A after the merge, with both writes
    // intact. An unguarded walk over that never terminates. See CYCLE NOTE.
    const seen = new Set<string>()
    const remove = (nodeId: string) => {
      if (seen.has(nodeId)) return
      seen.add(nodeId)
      Array.from(nodesMap.entries())
        .filter(([, n]) => n.parentId === nodeId)
        .forEach(([childId]) => remove(childId))
      nodesMap.delete(nodeId)
      // Same transaction as the record, or undo of a delete restores a node
      // whose title is gone and fragments orphan in the doc forever.
      titlesMap.delete(nodeId)
    }
    remove(id)
  })
  // Note: nodeContents entry intentionally NOT deleted — supports undo restoration
}

export function addSibling(doc: Y.Doc, refId: string): string {
  const nodesMap = getNodesMap(doc)
  const node = nodesMap.get(refId)
  if (!node) return createNode(doc, null)
  const siblings = getSortedSiblings(nodesMap, node.parentId)
  const idx = siblings.findIndex(([id]) => id === refId)
  const prev = siblings[idx]
  if (!prev) return createNode(doc, node.parentId)
  const next = siblings[idx + 1]
  const order = next ? (prev[1].order + next[1].order) / 2 : prev[1].order + 1
  return createNode(doc, node.parentId, "", undefined, order)
}

export function addChild(
  doc: Y.Doc,
  parentId: string,
  templateContent?: string,
): string {
  const nodesMap = getNodesMap(doc)
  const parent = nodesMap.get(parentId)
  if (parent) nodesMap.set(parentId, { ...parent, collapsed: false })
  return createNode(doc, parentId, "", undefined, undefined, templateContent)
}

export function setDefaultChildTemplate(
  doc: Y.Doc,
  nodeId: string,
  templateId: string | null,
): void {
  const nodesMap = getNodesMap(doc)
  const node = nodesMap.get(nodeId)
  if (!node) return
  const data = { ...(node.data ?? {}) }
  if (templateId === null) {
    delete data.defaultChildTemplateId
  } else {
    data.defaultChildTemplateId = templateId
  }
  nodesMap.set(nodeId, { ...node, data })
}

export function addRootSibling(doc: Y.Doc, refId: string): string {
  const nodesMap = getNodesMap(doc)
  let node = nodesMap.get(refId)
  let nodeId = refId
  // Bounded for the same reason getAncestors is — see its CYCLE NOTE.
  const seen = new Set<string>([refId])
  while (node?.parentId && !seen.has(node.parentId)) {
    nodeId = node.parentId
    seen.add(nodeId)
    node = nodesMap.get(nodeId)
  }
  if (!node) return createNode(doc, null)
  const roots = getSortedSiblings(nodesMap, null)
  const idx = roots.findIndex(([id]) => id === nodeId)
  const next = roots[idx + 1]
  const order = next ? (node.order + next[1].order) / 2 : node.order + 1
  return createNode(doc, null, "", undefined, order)
}

export function moveNode(
  doc: Y.Doc,
  id: string,
  direction: "up" | "down",
): void {
  const nodesMap = getNodesMap(doc)
  const node = nodesMap.get(id)
  if (!node) return
  const siblings = getSortedSiblings(nodesMap, node.parentId)
  const idx = siblings.findIndex(([sid]) => sid === id)
  const swapIdx = direction === "up" ? idx - 1 : idx + 1
  const target = siblings[swapIdx]
  if (!target) return
  const [otherId, other] = target
  doc.transact(() => {
    nodesMap.set(id, { ...node, order: other.order })
    nodesMap.set(otherId, { ...other, order: node.order })
  })
}

export function indentNode(doc: Y.Doc, id: string): void {
  const nodesMap = getNodesMap(doc)
  const node = nodesMap.get(id)
  if (!node) return
  const siblings = getSortedSiblings(nodesMap, node.parentId)
  const idx = siblings.findIndex(([sid]) => sid === id)
  const newParentEntry = idx > 0 ? siblings[idx - 1] : undefined
  if (!newParentEntry) return
  const [newParentId, newParent] = newParentEntry
  const newParentChildren = getSortedSiblings(nodesMap, newParentId)
  const lastChild = newParentChildren.at(-1)
  const order = lastChild ? lastChild[1].order + 1 : 0
  doc.transact(() => {
    nodesMap.set(id, { ...node, parentId: newParentId, order })
    nodesMap.set(newParentId, { ...newParent, collapsed: false })
  })
}

export function outdentNode(doc: Y.Doc, id: string): void {
  const nodesMap = getNodesMap(doc)
  const node = nodesMap.get(id)
  if (!node?.parentId) return
  const parent = nodesMap.get(node.parentId)
  if (!parent) return
  const grandParentSiblings = getSortedSiblings(nodesMap, parent.parentId)
  const parentIdx = grandParentSiblings.findIndex(
    ([sid]) => sid === node.parentId,
  )
  const next = grandParentSiblings[parentIdx + 1]
  const order = next ? (parent.order + next[1].order) / 2 : parent.order + 1
  nodesMap.set(id, { ...node, parentId: parent.parentId, order })
}

// Timestamps are not edits: an origin the undo manager does not track, so
// Cmd+Z never spends a step undoing a modifiedAt bump.
export const TOUCH_ORIGIN = Symbol("touch-node")

// Advance a node's modifiedAt. Call after any user edit to the node that isn't
// already routed through updateStyle — its markdown content changing, or a
// title editing session ending.
export function touchNode(doc: Y.Doc, id: string): void {
  const nodesMap = getNodesMap(doc)
  const node = nodesMap.get(id)
  if (node) {
    doc.transact(
      () => nodesMap.set(id, { ...node, modifiedAt: Date.now() }),
      TOUCH_ORIGIN,
    )
  }
}

// The migration is not an edit either — and this one matters. v3's in-place
// migration ran with origin `null`, which IS the undo manager's default
// tracked origin, so one Cmd+Z after opening an outline threw the migration
// away.
export const MIGRATION_ORIGIN = Symbol("title-migration")

/**
 * Adopts every node that still carries a legacy `title` on its record into the
 * titles map. Idempotent and self-healing: the gate is `titles.has(id)`, which
 * is the state itself and cannot go stale, so this runs on every outline load
 * and also repairs records written by a build that predates the fragments.
 *
 * The legacy `title`/`titleMarks` fields are left on the record on purpose —
 * stripping them would be a whole-record write per node, and an old build
 * still running on another device reads them.
 */
export function migrateTitles(doc: Y.Doc): void {
  const nodesMap = getNodesMap(doc)
  const titles = getTitlesMap(doc)
  doc.transact(() => {
    for (const [id, record] of nodesMap.entries()) {
      if (titles.has(id)) continue
      ensureTitleFragment(doc, id)
      const legacy = record as Partial<NodeRecord>
      if (legacy.title) {
        writeTitleFromMarks(doc, id, legacy.title, legacy.titleMarks)
      }
      sanitizeTitleFragment(doc, id)
    }
  }, MIGRATION_ORIGIN)
}

export function toggleCollapse(doc: Y.Doc, id: string): void {
  const nodesMap = getNodesMap(doc)
  const node = nodesMap.get(id)
  if (node) nodesMap.set(id, { ...node, collapsed: !node.collapsed })
}

/**
 * Expand every collapsed ancestor of `id` so its row becomes visible.
 *
 * One transaction, so revealing a node is one thing to undo rather than one
 * per level. `seen` is the same cycle guard deleteNode carries: parentId is a
 * plain LWW field, so a merge really can produce A.parent = B and B.parent = A.
 */
export function revealNode(doc: Y.Doc, id: string): void {
  const nodesMap = getNodesMap(doc)
  doc.transact(() => {
    const seen = new Set<string>([id])
    let currentId = nodesMap.get(id)?.parentId ?? null
    while (currentId && !seen.has(currentId)) {
      seen.add(currentId)
      const node = nodesMap.get(currentId)
      if (!node) break
      if (node.collapsed) nodesMap.set(currentId, { ...node, collapsed: false })
      currentId = node.parentId
    }
  })
}

export function moveNodeBefore(doc: Y.Doc, id: string, targetId: string): void {
  const nodesMap = getNodesMap(doc)
  const target = nodesMap.get(targetId)
  if (!target) return
  const siblings = getSortedSiblings(nodesMap, target.parentId)
  const filtered = siblings.filter(([sid]) => sid !== id)
  const idx = filtered.findIndex(([sid]) => sid === targetId)
  const prev = filtered[idx - 1]
  const order = prev ? (prev[1].order + target.order) / 2 : target.order - 1
  const node = nodesMap.get(id)
  if (node) nodesMap.set(id, { ...node, parentId: target.parentId, order })
}

export function moveNodeAfter(doc: Y.Doc, id: string, targetId: string): void {
  const nodesMap = getNodesMap(doc)
  const target = nodesMap.get(targetId)
  if (!target) return
  const siblings = getSortedSiblings(nodesMap, target.parentId)
  const filtered = siblings.filter(([sid]) => sid !== id)
  const idx = filtered.findIndex(([sid]) => sid === targetId)
  const next = filtered[idx + 1]
  const order = next ? (target.order + next[1].order) / 2 : target.order + 1
  const node = nodesMap.get(id)
  if (node) nodesMap.set(id, { ...node, parentId: target.parentId, order })
}

export function moveNodeAsLastChild(
  doc: Y.Doc,
  id: string,
  targetParentId: string,
): void {
  const nodesMap = getNodesMap(doc)
  const children = getSortedSiblings(nodesMap, targetParentId)
  const filtered = children.filter(([cid]) => cid !== id)
  const lastChild = filtered.at(-1)
  const order = lastChild ? lastChild[1].order + 1 : 0
  const node = nodesMap.get(id)
  if (node) nodesMap.set(id, { ...node, parentId: targetParentId, order })
}

export function pasteSubtree(
  doc: Y.Doc,
  payload: ClipboardPayload,
  parentId: string | null,
  afterNodeId: string,
): string[] {
  if (payload.nodes.length === 0) return []
  const nodesMap = getNodesMap(doc)
  const afterNode = nodesMap.get(afterNodeId)
  if (!afterNode) return []

  const siblings = getSortedSiblings(nodesMap, parentId)
  const afterIdx = siblings.findIndex(([id]) => id === afterNodeId)
  const nextSibling = siblings[afterIdx + 1]
  const N = payload.nodes.length
  const rootIds: string[] = []

  const insertNode = (
    node: ClipboardNode,
    nodeParentId: string | null,
    order: number | undefined,
  ): void => {
    // A foreign clipboard payload is untrusted: `style` may be missing
    // entirely, and reading its keys unguarded threw inside doc.transact and
    // aborted the whole paste. createNode normalizes the marks.
    const newId = createNode(
      doc,
      nodeParentId,
      node.title,
      undefined,
      order,
      undefined,
      node.titleMarks,
    )
    if (node.style && Object.keys(node.style).length > 0) {
      const n = nodesMap.get(newId)
      if (n) nodesMap.set(newId, { ...n, style: node.style })
    }
    if (nodeParentId === parentId) rootIds.push(newId)
    for (const child of node.children ?? []) {
      insertNode(child, newId, undefined)
    }
  }

  doc.transact(() => {
    const baseOrder = afterNode.order
    const gap = nextSibling ? nextSibling[1].order - baseOrder : null
    const step = gap !== null ? gap / (N + 1) : 1
    for (let i = 0; i < N; i++) {
      const node = payload.nodes[i]
      if (!node) continue
      insertNode(node, parentId, baseOrder + step * (i + 1))
    }
  })

  return rootIds
}

// Takes the materialised snapshot, not the Y.Map: the live record has no
// title any more. Keying a breadcrumb memo on the snapshot also fixes a
// stale-on-rename bug, since the Y.Map reference never changes.
//
// CYCLE NOTE — the `seen` set is load-bearing, not paranoia. `parentId` is
// whole-record last-writer-wins, and a merge does not arbitrate between two
// different keys: if one peer drags A into B while another drags B into A,
// both writes survive and the merged document really does contain
// A.parent = B, B.parent = A. An archive with a hand-edited nodes.json gets
// there too. App.tsx calls this in the render body for the active row, so an
// unbounded walk is a frozen tab, not a slow one.
export function getAncestors(
  nodes: Map<string, NodeRecord>,
  id: string,
): { id: string; title: string }[] {
  const result: { id: string; title: string }[] = []
  const seen = new Set<string>([id])
  let currentId = id
  while (true) {
    const node = nodes.get(currentId)
    if (!node?.parentId) break
    const parent = nodes.get(node.parentId)
    if (!parent) break
    if (seen.has(node.parentId)) break
    seen.add(node.parentId)
    result.unshift({ id: node.parentId, title: parent.title })
    currentId = node.parentId
  }
  return result
}

export function clearPendingContent(doc: Y.Doc, nodeId: string): void {
  const nodesMap = getNodesMap(doc)
  const node = nodesMap.get(nodeId)
  if (!node || !node.data?.pendingContent) return
  const { pendingContent: _, ...restData } = node.data
  nodesMap.set(nodeId, { ...node, data: restData })
}
