import {
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
  useSyncExternalStore,
} from "react"
import * as Y from "yjs"
import {
  updateTitle as storeUpdateTitle,
  setTitleAndMarks,
  getActiveNodeId,
  setActiveNodeId,
  pasteSubtree,
  createNode,
  getNodesMap,
} from "../store"
import { NodeYRecord, OutletNode, TitleMark } from "../types"
import { applyMark, remapMarks, type EditRange } from "../titleMarks"
import {
  clearPendingTitleEdit,
  clearTitleSelection,
  consumePendingTitleEdit,
} from "../titleSelection"
import { parseClipboard } from "../utils/clipboard"
import {
  dispatchOutlineKey,
  OutlineKeyContext,
  OriginalTitleSnapshot,
} from "./outlineKeyboard"

function flattenVisibleNodes(
  nodesSnapshot: Map<string, NodeYRecord>,
): OutletNode[] {
  const result: OutletNode[] = []

  const childMap = new Map<string | null, [string, NodeYRecord][]>()
  for (const [id, node] of nodesSnapshot) {
    const key = node.parentId
    if (!childMap.has(key)) childMap.set(key, [])
    childMap.get(key)!.push([id, node])
  }
  for (const children of childMap.values()) {
    children.sort(([, a], [, b]) => a.order - b.order)
  }

  const visit = (id: string, node: NodeYRecord, depth: number) => {
    const children = childMap.get(id) ?? []
    result.push({
      id,
      parentId: node.parentId,
      title: node.title,
      depth,
      style: node.style || {},
      // Load-bearing: without this the row renders unformatted AND
      // originalTitleRef snapshots undefined marks, so insert.cancel would
      // "restore" a title that has lost every mark.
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

/**
 * Typing the closing backtick of a `` `text` `` pair strips both backticks and
 * marks what was between them as code — the same trick highlightPlugin.ts uses
 * for `==text==`. Only reachable with a real EditRange, because that is the
 * only way to know *which* character was just typed.
 *
 * Returns the write to perform, or null when this edit did not close a pair.
 */
function backtickCodeWrite(
  record: NodeYRecord,
  text: string,
  edit: EditRange,
): { title: string; marks: TitleMark[]; caret: number } | null {
  if (edit.insertedLength !== 1 || text[edit.from] !== "`") return null
  const open = text.lastIndexOf("`", edit.from - 1)
  // No opener, an empty pair (``), or — because lastIndexOf clamps a negative
  // fromIndex to 0 — the just-typed backtick finding itself at index 0.
  if (open < 0 || open >= edit.from - 1) return null

  // Three position maps, each with its own exact range, applied in
  // right-to-left order so earlier indices stay valid. Collapsing them into a
  // single edit spanning the pair would map every interior position to `open`
  // and wipe any mark already inside the backticks.
  const typed = remapMarks(record.titleMarks, record.title, text, edit)
  const withoutClose = text.slice(0, edit.from) + text.slice(edit.from + 1)
  const closed = remapMarks(typed, text, withoutClose, {
    from: edit.from,
    to: edit.from + 1,
    insertedLength: 0,
  })
  const title = withoutClose.slice(0, open) + withoutClose.slice(open + 1)
  const opened = remapMarks(closed, withoutClose, title, {
    from: open,
    to: open + 1,
    insertedLength: 0,
  })

  const end = open + (edit.from - open - 1)
  return {
    title,
    marks: applyMark(opened, open, end, { code: true }),
    caret: end,
  }
}

function useNodesSnapshot(
  nodesMap: Y.Map<NodeYRecord>,
): Map<string, NodeYRecord> {
  const cacheRef = useRef<{
    map: Y.Map<NodeYRecord>
    snapshot: Map<string, NodeYRecord>
  }>({
    map: nodesMap,
    snapshot: new Map(nodesMap.entries()),
  })

  // Synchronously update cache if nodesMap changed (outline switch)
  if (cacheRef.current.map !== nodesMap) {
    cacheRef.current = {
      map: nodesMap,
      snapshot: new Map(nodesMap.entries()),
    }
  }

  const subscribe = useCallback(
    (cb: () => void) => {
      const handler = () => {
        cacheRef.current = {
          ...cacheRef.current,
          snapshot: new Map(nodesMap.entries()),
        }
        cb()
      }
      nodesMap.observeDeep(handler)
      return () => nodesMap.unobserveDeep(handler)
    },
    [nodesMap],
  )

  const getSnapshot = useCallback(() => cacheRef.current.snapshot, [])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

// Snapshot of everything the keyboard dispatch and other handlers need to
// read synchronously. Updated in render so every handler always sees the
// latest state without scheduling.
interface LiveState {
  activeId: string | null
  mode: "nav" | "insert"
  nodes: OutletNode[]
  nodeMap: Map<string, NodeYRecord>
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

  // originalTitle is plain mutable state (not React state) — handlers read
  // and write it directly, no re-render needed. It carries the marks too:
  // restoring the text alone would leave the edited run's marks behind.
  const originalTitleRef = useRef<OriginalTitleSnapshot | null>(null)

  const nodesMap = useMemo(() => getNodesMap(outlineDoc), [outlineDoc])
  const undoManager = useMemo(
    () => new Y.UndoManager(nodesMap, { captureTimeout: 500 }),
    [nodesMap],
  )

  const nodesSnapshot = useNodesSnapshot(nodesMap)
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

  // The title-on-entry snapshot for `id`, or a blank one when the node is
  // gone. insert.cancel writes exactly this back, so it must always describe
  // the row that is actually being edited.
  const snapshotTitle = useCallback((id: string | null) => {
    const node = liveRef.current.nodes.find((n) => n.id === id)
    originalTitleRef.current = node
      ? { title: node.title, marks: node.titleMarks }
      : { title: "", marks: undefined }
  }, [])

  const handleSetActive = useCallback(
    (id: string) => {
      // Update liveRef synchronously, not just via the next render. Callers do
      // `setActiveId(id); setMode("insert")` in one tick (row double-click is
      // the live example), and React state has not moved yet at that point — so
      // a setMode with no forId used to snapshot the PREVIOUS row's title and
      // insert.cancel then wrote it to the wrong node.
      const previous = liveRef.current.activeId
      liveRef.current.activeId = id
      setActiveId(id)
      if (previous === id) return
      // Moving the active row *while already in insert mode* — a left-click or
      // a right-click on another row — leaves that row rendering an <input>
      // with the previous row's snapshot still loaded. Escape would then write
      // the old row's title and marks onto the new one, permanently. Every
      // active-id change funnels through here, so re-snapshotting here covers
      // all of them.
      if (liveRef.current.mode === "insert") snapshotTitle(id)
      // The selection belongs to the row we just left.
      clearTitleSelection()
      clearPendingTitleEdit()
    },
    [snapshotTitle],
  )

  const handleSetMode = useCallback(
    (m: "nav" | "insert", forId?: string) => {
      liveRef.current.mode = m
      if (m === "insert") {
        snapshotTitle(forId ?? liveRef.current.activeId)
      } else {
        originalTitleRef.current = null
        // Leaving insert mode ends the selection the user could see. Without
        // this the stale range still answers "what is selected", so a
        // right-click format action or a nav-mode Cmd+B would apply a mark to
        // invisible characters instead of styling the row.
        clearTitleSelection()
      }
      setMode(m)
    },
    [snapshotTitle],
  )

  const handleUpdateTitle = useCallback(
    (id: string, text: string) => {
      // Recorded on beforeinput by the title input. With it remapMarks gets
      // the exact range that was replaced instead of an ambiguous diff.
      const edit = consumePendingTitleEdit(id)
      const record = edit ? nodesMap.get(id) : undefined
      const backtick = record && edit && backtickCodeWrite(record, text, edit)
      if (backtick) {
        // Its own undo step: Cmd+Z should give the backticks back, not undo
        // whatever the user typed in the preceding half second.
        undoManager.stopCapturing()
        setTitleAndMarks(outlineDoc, id, backtick.title, backtick.marks)
        // The write shortened the title by two, so the input's caret has to
        // be moved back with it. Same shape as insertDateText.
        const input = document.activeElement
        if (input instanceof HTMLInputElement) {
          const { caret } = backtick
          requestAnimationFrame(() => input.setSelectionRange(caret, caret))
        }
        return
      }
      storeUpdateTitle(outlineDoc, id, text, edit)
    },
    [outlineDoc, nodesMap, undoManager],
  )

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
        originalTitleRef,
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
      // In insert mode the row's <input> is focused — let the browser paste
      // text into the field instead of creating new outline items.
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
    activeId,
    mode,
    setActiveId: handleSetActive,
    setMode: handleSetMode,
    updateTitle: handleUpdateTitle,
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
