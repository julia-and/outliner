import {
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
  useSyncExternalStore,
} from "react"
import * as Y from "yjs"
import { ySyncPluginKey } from "y-prosemirror"
import {
  getActiveNodeId,
  setActiveNodeId,
  pasteSubtree,
  createNode,
  getNodesMap,
  getTitlesMap,
  migrateTitles,
  titleProjection,
} from "../store"
import { NodeRecord, NodeYRecord, OutletNode, TitleMark } from "../types"
import { parseClipboard } from "../utils/clipboard"
import { dispatchOutlineKey, OutlineKeyContext } from "./outlineKeyboard"

function flattenVisibleNodes(
  nodesSnapshot: Map<string, NodeRecord>,
): OutletNode[] {
  const result: OutletNode[] = []

  const childMap = new Map<string | null, [string, NodeRecord][]>()
  for (const [id, node] of nodesSnapshot) {
    const key = node.parentId
    if (!childMap.has(key)) childMap.set(key, [])
    childMap.get(key)!.push([id, node])
  }
  for (const children of childMap.values()) {
    children.sort(([, a], [, b]) => a.order - b.order)
  }

  const visit = (id: string, node: NodeRecord, depth: number) => {
    const children = childMap.get(id) ?? []
    result.push({
      id,
      parentId: node.parentId,
      // Read off the snapshot, never `titleOf(doc, id)`. This runs per visible
      // row on every Y change, and the row filter in OutlineView runs over the
      // result again in its render body — a lazy fragment read here would put
      // a toDelta() per row into both hot paths instead of the one the
      // snapshot's title cache already paid for.
      title: node.title,
      depth,
      style: node.style || {},
      // Reference-stable for untouched rows (it comes straight out of the
      // title cache), which is what keeps TitleSegments' useMemo on
      // [title, marks] from re-cutting every row's segments per keystroke.
      titleMarks: node.titleMarks,
      collapsed: node.collapsed,
      hasChildren: children.length > 0,
      data: node.data || {},
    })
    if (!node.collapsed) {
      for (const [childId, childNode] of children)
        visit(childId, childNode, depth + 1)
    }
  }

  const roots = childMap.get(null) ?? []
  for (const [id, node] of roots) visit(id, node, 0)

  return result
}

// --- The snapshot -----------------------------------------------------------
//
// Titles moved out of the node record into a sibling Y.Map of Y.XmlFragments,
// with no string mirror left behind. Observing the nodes map alone therefore
// re-renders nothing when a title changes, and every title in the app looks
// frozen. Both maps are observed, and the snapshot materialises the title back
// onto the record so that nothing downstream of this hook changed shape.

type TitleProjection = { title: string; titleMarks?: TitleMark[] }

interface SnapshotCache {
  nodesMap: Y.Map<NodeYRecord>
  titlesMap: Y.Map<Y.XmlFragment>
  /** nodeId -> projected title. Invalidated per id, not wholesale. */
  titleCache: Map<string, TitleProjection>
  snapshot: Map<string, NodeRecord>
}

function buildSnapshot(cache: SnapshotCache): Map<string, NodeRecord> {
  const { nodesMap, titlesMap, titleCache } = cache
  const snapshot = new Map<string, NodeRecord>()
  for (const [id, record] of nodesMap.entries()) {
    let projection = titleCache.get(id)
    if (!projection) {
      projection = titleProjection(titlesMap.get(id))
      titleCache.set(id, projection)
    }
    snapshot.set(id, { ...record, ...projection })
  }
  // A deleted node leaves its projection behind. Only walk the cache when it
  // is actually bigger than the outline, so the common rebuild stays O(n).
  if (titleCache.size > snapshot.size) {
    for (const id of titleCache.keys()) {
      if (!snapshot.has(id)) titleCache.delete(id)
    }
  }
  return snapshot
}

function freshCache(
  nodesMap: Y.Map<NodeYRecord>,
  titlesMap: Y.Map<Y.XmlFragment>,
): SnapshotCache {
  const cache: SnapshotCache = {
    nodesMap,
    titlesMap,
    titleCache: new Map(),
    snapshot: new Map(),
  }
  cache.snapshot = buildSnapshot(cache)
  return cache
}

function useNodesSnapshot(
  nodesMap: Y.Map<NodeYRecord>,
  titlesMap: Y.Map<Y.XmlFragment>,
): Map<string, NodeRecord> {
  const cacheRef = useRef<SnapshotCache | null>(null)

  // Rebuild synchronously on an outline switch. BOTH identities are compared:
  // checking only the nodes map would render outline A's structure against
  // outline B's titles for a frame.
  if (
    !cacheRef.current ||
    cacheRef.current.nodesMap !== nodesMap ||
    cacheRef.current.titlesMap !== titlesMap
  ) {
    cacheRef.current = freshCache(nodesMap, titlesMap)
  }

  const subscribe = useCallback(
    (cb: () => void) => {
      // The SNAPSHOT is always rebuilt synchronously. The NOTIFY is deferred
      // for exactly one transaction origin, and that origin is the whole point:
      //
      // `ySyncPluginKey` is what y-prosemirror stamps on the transaction it
      // opens from its own ySyncPlugin `view.update` — i.e. from inside a React
      // commit. Calling `cb()` from there makes React count the store re-render
      // as a NESTED update, and creating rows quickly (Enter, type, Escape,
      // repeated with no waiting) hit the nested-update limit: four "Maximum
      // update depth exceeded" errors, after which the whole React tree
      // unmounted to a blank page one run and swallowed a row plus the six
      // keystrokes after it on another.
      //
      // Every other origin — a structural edit from a React event handler, a
      // remote update from the y-dexie provider, undo, the migration — reaches
      // this from outside the commit phase and notifies synchronously, exactly
      // as before. That is deliberate: coalescing them all would have made a
      // whole class of "mutate the doc, assert the render" behaviour async for
      // no benefit.
      //
      // Eager rebuild, late notify, never the reverse: useSyncExternalStore
      // re-reads getSnapshot on every render, so a render that beats the
      // microtask still sees the new data. A deferred rebuild would hand it
      // stale data instead.
      let queued = false
      let cancelled = false
      const notify = () => {
        queued = false
        if (!cancelled) cb()
      }
      const rebuild = (transaction: Y.Transaction) => {
        const cache = cacheRef.current
        if (!cache) return
        cacheRef.current = { ...cache, snapshot: buildSnapshot(cache) }
        if (transaction.origin !== ySyncPluginKey) {
          cb()
          return
        }
        if (queued) return
        queued = true
        queueMicrotask(notify)
      }

      // Structure changed. No title can have changed with it, so the title
      // cache survives whole and the rebuild is n spreads and nothing else.
      const onNodes = (
        _events: Y.YEvent<Y.AbstractType<unknown>>[],
        transaction: Y.Transaction,
      ) => rebuild(transaction)

      // Titles changed. Invalidate only the ids the events name: observeDeep
      // reports `path[0] === nodeId` for a nested text or format change, and
      // an empty path with `changes.keys` when a fragment is added to or
      // removed from the map itself.
      const onTitles = (
        events: Y.YEvent<Y.AbstractType<unknown>>[],
        transaction: Y.Transaction,
      ) => {
        const cache = cacheRef.current
        if (!cache) return
        for (const event of events) {
          const [first] = event.path
          if (typeof first === "string") {
            cache.titleCache.delete(first)
          } else {
            for (const id of event.changes.keys.keys()) {
              cache.titleCache.delete(id)
            }
          }
        }
        rebuild(transaction)
      }

      nodesMap.observeDeep(onNodes)
      titlesMap.observeDeep(onTitles)
      return () => {
        cancelled = true
        nodesMap.unobserveDeep(onNodes)
        titlesMap.unobserveDeep(onTitles)
      }
    },
    [nodesMap, titlesMap],
  )

  const getSnapshot = useCallback(() => cacheRef.current!.snapshot, [])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

// Snapshot of everything the keyboard dispatch and other handlers need to
// read synchronously. Updated in render so every handler always sees the
// latest state without scheduling.
interface LiveState {
  activeId: string | null
  mode: "nav" | "insert"
  nodes: OutletNode[]
  nodeMap: Map<string, NodeRecord>
  getTemplateContent?: (id: string) => string | undefined
  onFocusEditor?: () => void
}

export function useOutline(
  outlineDoc: Y.Doc,
  isNew = false,
  getTemplateContent?: (templateId: string) => string | undefined,
  onFocusEditor?: () => void,
) {
  const [activeId, setActiveId] = useState<string | null>(getActiveNodeId)
  const [mode, setMode] = useState<"nav" | "insert">("nav")

  const nodesMap = useMemo(() => getNodesMap(outlineDoc), [outlineDoc])
  const titlesMap = useMemo(() => getTitlesMap(outlineDoc), [outlineDoc])

  // ONE undo manager for the whole outline doc, and never a yUndoPlugin
  // alongside it. Two managers over one fragment both record, each undo()
  // carries its own origin, and the second one replays against content that
  // has already moved — proven to lose the <title> unrecoverably.
  //
  // Both options are load-bearing:
  //  - scope: without titlesMap no title edit is ever on the stack, and one
  //    Cmd+Z jumps straight past the typing to the previous structural op and
  //    deletes the whole node.
  //  - trackedOrigins: y-prosemirror transacts with ySyncPluginKey, which is
  //    not in the default Set([null, self]), so title keystrokes would not be
  //    recorded at all. MIGRATION_ORIGIN and TOUCH_ORIGIN are deliberately
  //    absent — a migration and a timestamp are not undoable edits.
  const undoManager = useMemo(
    () =>
      new Y.UndoManager([nodesMap, titlesMap], {
        captureTimeout: 500,
        trackedOrigins: new Set([null, ySyncPluginKey]),
      }),
    [nodesMap, titlesMap],
  )

  const nodesSnapshot = useNodesSnapshot(nodesMap, titlesMap)
  const nodes = useMemo(
    () => flattenVisibleNodes(nodesSnapshot),
    [nodesSnapshot],
  )

  // Single liveRef for handlers to read. Assigned in render so it always
  // reflects the latest render's state without needing a useEffect chain.
  const liveRef = useRef<LiveState>({
    activeId,
    mode,
    nodes,
    nodeMap: nodesSnapshot,
    getTemplateContent,
    onFocusEditor,
  })
  liveRef.current = {
    activeId,
    mode,
    nodes,
    nodeMap: nodesSnapshot,
    getTemplateContent,
    onFocusEditor,
  }

  useEffect(() => {
    setActiveNodeId(activeId)
  }, [activeId])

  // Adopt any node that still carries a legacy `title` on its record into the
  // titles map. Idempotent and gated on `titles.has(id)` — which is the state
  // itself, so it cannot go stale — and transacted under MIGRATION_ORIGIN,
  // which the undo manager does not track. That combination is why it is safe
  // to run on every outline load: it also repairs records written by a build
  // that predates the fragments, and no Cmd+Z can throw it away.
  //
  // Ordered before the seeding effect below so a brand-new outline is never
  // migrated over a node the same commit just created.
  //
  // It also has to keep running. The service worker calls `skipWaiting`, so a
  // PR #20 client stays alive on another device across the whole rollout, and a
  // node it creates arrives as a record with a legacy `title` and no fragment.
  // A load-only migration rendered that row empty until the next reload, which
  // is exactly the window in which it happens. Observing the nodes map for
  // *added* keys with no fragment closes it.
  //
  // A legacy RENAME of an already-migrated node is still lost — `titles.has(id)`
  // is true and the fragment is the truth. That is accepted ceiling #3 in the
  // plan; nothing in the doc can arbitrate it, because the old build has
  // already shipped.
  useEffect(() => {
    migrateTitles(outlineDoc)
    // Deferred, not inline: these observers fire inside the transaction that
    // delivered the update, and a nested doc.transact would inherit that
    // transaction's origin instead of MIGRATION_ORIGIN — putting the migration
    // back on the undo stack, which is the exact bug MIGRATION_ORIGIN exists
    // to prevent.
    let queued = false
    const adopt = () => {
      queued = false
      migrateTitles(outlineDoc)
    }
    const onNodes = (event: Y.YMapEvent<NodeYRecord>) => {
      if (queued) return
      for (const [id, change] of event.changes.keys) {
        if (change.action !== "add" || titlesMap.has(id)) continue
        queued = true
        queueMicrotask(adopt)
        return
      }
    }
    nodesMap.observe(onNodes)
    return () => nodesMap.unobserve(onNodes)
  }, [outlineDoc, nodesMap, titlesMap])

  // Auto-init empty outline: only seed for outlines created in this session.
  // Read nodesMap.size directly (not the React snapshot) so StrictMode's
  // double-fire sees the node added by the first invocation and skips the
  // second.
  useEffect(() => {
    if (isNew && nodesMap.size === 0) {
      createNode(outlineDoc, null, "Welcome to Outline")
    }
  }, [outlineDoc, isNew, nodesMap])

  // Auto-select: restore persisted selection if still valid, else fall back
  // to first node.
  useEffect(() => {
    const first = nodes[0]
    if (!first) return
    const current = liveRef.current.activeId
    if (current && nodes.some((n) => n.id === current)) return
    setActiveId(first.id)
  }, [nodes])

  const handleSetActive = useCallback((id: string) => {
    // Update liveRef synchronously, not just via the next render. Callers do
    // `setActiveId(id); setMode("insert")` in one tick (row double-click is
    // the live example), and React state has not moved yet at that point.
    liveRef.current.activeId = id
    setActiveId(id)
  }, [])

  const handleSetMode = useCallback((m: "nav" | "insert") => {
    liveRef.current.mode = m
    setMode(m)
  }, [])

  const handleUndo = useCallback(() => undoManager.undo(), [undoManager])
  const handleRedo = useCallback(() => undoManager.redo(), [undoManager])
  const stopCapturing = useCallback(
    () => undoManager.stopCapturing(),
    [undoManager],
  )

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent | KeyboardEvent) => {
      const live = liveRef.current
      const idx = live.nodes.findIndex((n) => n.id === live.activeId)
      const ctx: OutlineKeyContext = {
        e,
        doc: outlineDoc,
        nodes: live.nodes,
        nodeMap: live.nodeMap,
        activeId: live.activeId,
        idx,
        setActive: handleSetActive,
        setMode: handleSetMode,
        undo: handleUndo,
        redo: handleRedo,
        focusEditor: live.onFocusEditor,
        getTemplateContent: live.getTemplateContent,
        stopCapturing,
      }
      dispatchOutlineKey(ctx, live.mode)
    },
    [
      outlineDoc,
      handleSetActive,
      handleSetMode,
      handleUndo,
      handleRedo,
      stopCapturing,
    ],
  )

  const handlePasteEvent = useCallback(
    async (e: React.ClipboardEvent) => {
      const live = liveRef.current
      if (!live.activeId) return
      // In insert mode the row owns a ProseMirror view — let it handle the
      // paste into the title instead of creating new outline items.
      if (live.mode === "insert") return
      e.preventDefault()
      const html = e.clipboardData.getData("text/html") || null
      const plain = e.clipboardData.getData("text/plain") || null
      const payload = parseClipboard(html, plain)
      if (payload.nodes.length === 0) return
      const node = live.nodeMap.get(live.activeId)
      const parentId = node?.parentId ?? null
      const newIds = pasteSubtree(outlineDoc, payload, parentId, live.activeId)
      const firstNew = newIds[0]
      if (firstNew) handleSetActive(firstNew)
    },
    [outlineDoc, handleSetActive],
  )

  return {
    nodes,
    nodeMap: nodesSnapshot,
    // The title editor needs the fragment for its ySyncPlugin, and the undo
    // manager for its Mod-z keymap entry and its selection-restoring plugin.
    // Both must be THESE instances: a second UndoManager over the same
    // fragment desyncs, and yUndoPlugin's view.destroy() would call
    // undoManager.destroy() and wipe the outline's history on every blur.
    titlesMap,
    undoManager,
    activeId,
    mode,
    setActiveId: handleSetActive,
    setMode: handleSetMode,
    handleKeyDown,
    handlePasteEvent,
    handleUndo,
    handleRedo,
    // The undo manager is private to this hook, but the format panel writes
    // marks too and needs the same capture break the keyboard path gets via
    // OutlineKeyContext — otherwise a click-to-format merges into whatever
    // the user typed in the preceding half second.
    stopCapturing,
  }
}
