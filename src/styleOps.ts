import * as Y from "yjs"
import { NodeYRecord, NodeStyle } from "./types"
import { getNodesMap } from "./nodeOps"
import { clearTitleMarks } from "./titleFragment"

function mergeStyle(
  current: NodeStyle | undefined,
  patch: Partial<NodeStyle>,
): NodeStyle {
  const merged = { ...(current ?? {}), ...patch }
  for (const k of Object.keys(merged)) {
    if ((merged as Record<string, unknown>)[k] === undefined) {
      delete (merged as Record<string, unknown>)[k]
    }
  }
  return merged
}

export interface StyleUpdateOptions {
  /**
   * Also drop every range mark on the title. "Clear formatting" is the one
   * action that must reach both layers: it lives in a popover, where the
   * selection is always collapsed, so the range-mark path would otherwise
   * never fire and the marks would survive a clear.
   */
  clearMarks?: boolean
}

function nextRecord(
  node: NodeYRecord,
  style: Partial<NodeStyle>,
  modifiedAt: number,
): NodeYRecord {
  return { ...node, style: mergeStyle(node.style, style), modifiedAt }
}

export function updateStyle(
  doc: Y.Doc,
  id: string,
  style: Partial<NodeStyle>,
  options?: StyleUpdateOptions,
): void {
  const nodesMap = getNodesMap(doc)
  const node = nodesMap.get(id)
  if (!node) return
  // The marks live in the title fragment now, so clearing them is a second
  // write — kept in one transaction with the style so undo takes both back.
  doc.transact(() => {
    nodesMap.set(id, nextRecord(node, style, Date.now()))
    if (options?.clearMarks === true) clearTitleMarks(doc, id)
  })
}

export function updateStyleRecursive(
  doc: Y.Doc,
  id: string,
  style: Partial<NodeStyle>,
  options?: StyleUpdateOptions,
): void {
  const nodesMap = getNodesMap(doc)
  const clearMarks = options?.clearMarks === true
  const childMap = new Map<string | null, string[]>()
  for (const [nid, n] of nodesMap.entries()) {
    const list = childMap.get(n.parentId) ?? []
    list.push(nid)
    childMap.set(n.parentId, list)
  }
  const now = Date.now()
  // `parentId` is whole-record LWW, so a merge can genuinely produce
  // A.parent = B alongside B.parent = A (two peers dragging each other's node).
  // Without `seen` this walk never terminates. See getAncestors' CYCLE NOTE.
  const seen = new Set<string>()
  doc.transact(() => {
    const apply = (nodeId: string) => {
      if (seen.has(nodeId)) return
      seen.add(nodeId)
      const node: NodeYRecord | undefined = nodesMap.get(nodeId)
      if (!node) return
      nodesMap.set(nodeId, nextRecord(node, style, now))
      if (clearMarks) clearTitleMarks(doc, nodeId)
      const children = childMap.get(nodeId) ?? []
      for (const childId of children) apply(childId)
    }
    apply(id)
  })
}
