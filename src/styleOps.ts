import * as Y from "yjs"
import { NodeYRecord, NodeStyle } from "./types"
import { getNodesMap } from "./nodeOps"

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

// Returns the node with the style patch applied, and `titleMarks` stripped
// when asked. The key is deleted rather than set to undefined so the Y.Map
// value stays clean.
function nextRecord(
  node: NodeYRecord,
  style: Partial<NodeStyle>,
  modifiedAt: number,
  clearMarks: boolean,
): NodeYRecord {
  const merged: NodeYRecord = {
    ...node,
    style: mergeStyle(node.style, style),
    modifiedAt,
  }
  if (clearMarks) delete merged.titleMarks
  return merged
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
  nodesMap.set(
    id,
    nextRecord(node, style, Date.now(), options?.clearMarks === true),
  )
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
  doc.transact(() => {
    const apply = (nodeId: string) => {
      const node: NodeYRecord | undefined = nodesMap.get(nodeId)
      if (!node) return
      nodesMap.set(nodeId, nextRecord(node, style, now, clearMarks))
      const children = childMap.get(nodeId) ?? []
      for (const childId of children) apply(childId)
    }
    apply(id)
  })
}
