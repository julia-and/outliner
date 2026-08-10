import React, {
  useRef,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useSyncExternalStore,
} from "react"
import { t } from "@lingui/core/macro"
import { Trans } from "@lingui/react/macro"
import * as Y from "yjs"
import { useVirtualizer } from "@tanstack/react-virtual"
import { OutlineRow } from "./OutlineRow"
import {
  updateStyle,
  updateStyleRecursive,
  createNode,
  toggleCollapse,
  moveNodeBefore,
  moveNodeAfter,
  moveNodeAsLastChild,
  setDefaultChildTemplate,
  TemplateRow,
} from "../store"
import { VirtualElement } from "@floating-ui/react"
import { DexieYProvider } from "y-dexie"
import { yDocToProsemirrorJSON } from "y-prosemirror"
import type { Command } from "@milkdown/prose/state"
import { db } from "../db"
import { getNodesMap } from "../nodeOps"
import { getTitlesMap, titleProjection } from "../titleFragment"
import { normalize } from "../titleMarks"
import {
  overWholeTitle,
  runTitleCommand,
  setTitleValueMarks,
  titleSelectionAttributes,
  toggleTitleMark,
} from "../titleCommands"
import {
  getTitleView,
  notifyTitleViewChanged,
  subscribeTitleView,
  titleViewVersion,
} from "../titleViewRegistry"
import { subtreeToMarkdown, PMJson } from "../utils/markdownExport"
import { createMarkdownSerializer } from "../editor/markdownSerializer"
import type { FontFamilyKey } from "../utils/fonts"
import { getBindings, matchesBinding } from "../utils/shortcuts"
import styles from "./OutlineView.module.css"
import { MarkAttributes, NodeRecord, NodeStyle, OutletNode } from "../types"
import { Popover } from "./Popover"
import { FormatPanel, ToggleKey } from "./FormatPanel"
import { IconPickerPanel } from "./IconPickerPanel"

async function getContentJSON(nodeId: string): Promise<PMJson | null> {
  const row = await db.nodeContents.get(nodeId)
  if (!row?.content) return null
  const doc = row.content
  const provider = DexieYProvider.load(doc)
  try {
    await provider.whenLoaded
    return yDocToProsemirrorJSON(doc, "prosemirror")
  } finally {
    DexieYProvider.release(doc)
  }
}

let copyMarkdownInFlight = false

async function copySubtreeAsMarkdown(outlineDoc: Y.Doc, nodeId: string) {
  if (copyMarkdownInFlight) return
  copyMarkdownInFlight = true
  const serializer = await createMarkdownSerializer()
  try {
    // The records carry no title any more, so the exporter gets the same
    // materialised shape the snapshot layer builds. Reading `record.title`
    // here would export a tree of empty headings.
    const titles = getTitlesMap(outlineDoc)
    const nodesMap = new Map<string, NodeRecord>()
    for (const [id, record] of getNodesMap(outlineDoc).entries()) {
      nodesMap.set(id, { ...record, ...titleProjection(titles.get(id)) })
    }
    const md = await subtreeToMarkdown(
      nodeId,
      nodesMap,
      getContentJSON,
      serializer.serialize,
    )
    if (!md) return
    await navigator.clipboard.writeText(md).catch(() => {
      const ta = document.createElement("textarea")
      ta.value = md
      document.body.appendChild(ta)
      ta.select()
      document.execCommand("copy")
      document.body.removeChild(ta)
    })
  } finally {
    await serializer.destroy()
    copyMarkdownInFlight = false
  }
}

// Presets carry `var(--preset-*)` tokens, which are deliberately not members of
// COLOR_PALETTE. Whether such a colour survives as a *range* mark is decided by
// the mark whitelist, and `normalize` is that whitelist — so ask it instead of
// duplicating the set here. A preset whose colours it rejects stays a row-level
// action rather than writing a mark that the projection would drop and the
// sanitizer would strip on the next mount. That fallback is now unreachable for
// the shipped presets: titleMarks/titleFragment build their sets from
// ALLOWED_COLORS (utils/palette.ts), so every preset is a range action. It stays
// because the whitelist is the authority, not this list. The rejection is logged
// by normalize, once per colour, naming the token.
const storableColors = new Map<string, boolean>()

function isStorableColor(color: string): boolean {
  const cached = storableColors.get(color)
  if (cached !== undefined) return cached
  const ok = normalize([{ from: 0, to: 1, color }], 1) !== undefined
  storableColors.set(color, ok)
  return ok
}

interface OutlineViewProps {
  outlineDoc: Y.Doc
  nodes: OutletNode[]
  activeId: string | null
  mode: "nav" | "insert"
  setActiveId: (id: string) => void
  // `forId` names the row the mode change is for: setActiveId only lands on
  // the next render, so a caller doing `setActiveId(id); setMode("insert")` in
  // one tick would otherwise name the previously active row.
  setMode: (mode: "nav" | "insert", forId?: string) => void
  handleKeyDown: (e: React.KeyboardEvent | KeyboardEvent) => void
  handlePasteEvent: (e: React.ClipboardEvent) => void
  // Closes the undo manager's capture group. It merges by elapsed time only
  // (captureTimeout 500), so without this a mark written from the panel joins
  // the undo step of whatever was typed just before it.
  stopCapturing?: () => void
  // The outline's one undo manager, handed to the active row's title editor so
  // Cmd+Z while typing a title is the same history as Cmd+Z on the structure.
  undoManager?: Y.UndoManager
  templates?: TemplateRow[]
  containerRef?: React.RefObject<HTMLDivElement | null>
}

type DropTarget = {
  nodeId: string
  index: number
  position: "before" | "after" | "into"
}

type DragState = {
  draggingId: string
  subtreeIds: Set<string>
  mouseX: number
  mouseY: number
  dropTarget: DropTarget | null
}

function getDraggingSubtree(id: string, nodes: OutletNode[]): Set<string> {
  const idx = nodes.findIndex((n) => n.id === id)
  const base = nodes[idx]
  if (!base) return new Set([id])
  const result = new Set<string>([id])
  for (let i = idx + 1; i < nodes.length; i++) {
    const n = nodes[i]
    if (!n || n.depth <= base.depth) break
    result.add(n.id)
  }
  return result
}

function computeDropTarget(
  mouseY: number,
  container: HTMLDivElement,
  displayNodes: OutletNode[],
  virtualItems: Array<{ index: number; start: number; size: number }>,
  subtreeIds: Set<string>,
): DropTarget | null {
  const containerRect = container.getBoundingClientRect()
  const relativeY = mouseY - containerRect.top + container.scrollTop
  for (const vItem of virtualItems) {
    const node = displayNodes[vItem.index]
    if (!node || subtreeIds.has(node.id)) continue
    const itemTop = vItem.start
    const itemBottom = vItem.start + vItem.size
    if (relativeY >= itemTop && relativeY < itemBottom) {
      let position: DropTarget["position"]
      if (relativeY < itemTop + vItem.size * 0.3) position = "before"
      else if (relativeY > itemTop + vItem.size * 0.7) position = "after"
      else position = "into"
      return { nodeId: node.id, index: vItem.index, position }
    }
  }
  return null
}

export const OutlineView = ({
  outlineDoc,
  nodes,
  activeId,
  mode,
  setActiveId,
  setMode,
  handleKeyDown,
  handlePasteEvent,
  stopCapturing,
  undoManager,
  templates,
  containerRef,
}: OutlineViewProps) => {
  const parentRef = useRef<HTMLDivElement>(null)

  const [filterText, setFilterText] = useState("")
  const [contextMenu, setContextMenu] = useState<{
    open: boolean
    x: number
    y: number
    nodeId: string | null
    /** Opened by the keyboard: focus the panel, and hand focus back on close. */
    viaKeyboard?: boolean
  }>({ open: false, x: 0, y: 0, nodeId: null })
  const [iconPicker, setIconPicker] = useState<{
    open: boolean
    element: HTMLElement | null
    nodeId: string | null
  }>({ open: false, element: null, nodeId: null })

  // Subscribed for the re-render, not for the value. The panel's entire model
  // layer is the active row's ProseMirror view, and nothing else in React
  // notices when it mounts or when its selection moves — a right-click makes
  // the row active and opens the panel in the same commit, so without this the
  // buttons would render against a view that does not exist yet, and a
  // storedMarks change (which writes nothing to the Y.Doc, so the outline
  // snapshot does not move either) would never reach them at all.
  useSyncExternalStore(subscribeTitleView, titleViewVersion, titleViewVersion)

  const [dragState, setDragState] = useState<DragState | null>(null)
  const dragStateRef = useRef<DragState | null>(null)
  useEffect(() => {
    dragStateRef.current = dragState
  }, [dragState])

  const displayNodes = filterText.trim()
    ? nodes.filter((n) =>
        n.title.toLowerCase().includes(filterText.toLowerCase()),
      )
    : nodes

  const displayNodesRef = useRef(displayNodes)
  displayNodesRef.current = displayNodes

  const rowVirtualizer = useVirtualizer({
    count: displayNodes.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 32,
    overscan: 5,
  })
  const virtualizerRef = useRef(rowVirtualizer)
  virtualizerRef.current = rowVirtualizer

  // Typing here moves focus into the filter box, and a filter that excludes
  // the active row unmounts its editor — which is a *destroy*, not a blur, and
  // would leave the outline in insert mode with nothing to type into. Dropping
  // to nav is the whole remedy: the effect below refocuses the container, and
  // no text is lost because the fragment is already in Yjs.
  const changeFilter = useCallback(
    (value: string) => {
      setFilterText(value)
      setMode("nav")
    },
    [setMode],
  )

  // Enter and Escape inside a title, and the editor being destroyed under an
  // active row. All three mean the same thing: leave insert mode. Escape
  // deliberately no longer restores the pre-edit title — against a shared
  // fragment a restore is a new forward edit that clobbers whatever a second
  // device typed. Cmd+Z is the affordance now, and it works in insert mode.
  const exitInsert = useCallback(() => setMode("nav"), [setMode])

  // A boundary arrow inside the title: move the active row and stay in insert
  // mode. The test has to live in the editor (only it knows where the caret
  // is), so this is only ever called when the caret was already at the edge.
  const moveActive = useCallback(
    (direction: "up" | "down"): boolean => {
      const list = displayNodesRef.current
      const idx = list.findIndex((n) => n.id === activeId)
      if (idx < 0) return false
      const next = list[direction === "up" ? idx - 1 : idx + 1]
      if (!next) return false
      setActiveId(next.id)
      return true
    },
    [activeId, setActiveId],
  )

  // Nothing scrolled the active row into view before: the virtualizer only
  // renders what is on screen, so every jump that did not come from the mouse —
  // keyboard nav past the viewport edge, a breadcrumb, a node-link chip, the
  // command palette — could land on a row nobody could see. A filter that hides
  // the target is the same dead end with a different cause, so clear it.
  //
  // Guarded on the id rather than the dep list: `displayNodes` is a fresh array
  // every render, and re-running the scroll on every render would drag the user
  // back to the active row every time they scrolled away from it.
  const scrolledToRef = useRef<string | null>(null)
  useEffect(() => {
    if (!activeId || activeId === scrolledToRef.current) return
    const idx = displayNodes.findIndex((n) => n.id === activeId)
    if (idx < 0) {
      if (filterText && nodes.some((n) => n.id === activeId)) changeFilter("")
      return
    }
    scrolledToRef.current = activeId
    rowVirtualizer.scrollToIndex(idx, { align: "auto" })
  })

  // Focus management
  useEffect(() => {
    parentRef.current?.focus()
  }, [])

  useEffect(() => {
    if (mode === "nav") {
      parentRef.current?.focus({ preventScroll: true })
    }
  }, [mode])

  // Drag: start
  const startDrag = useCallback((id: string, e: React.PointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const subtreeIds = getDraggingSubtree(id, displayNodesRef.current)
    const newDs: DragState = {
      draggingId: id,
      subtreeIds,
      mouseX: e.clientX,
      mouseY: e.clientY,
      dropTarget: null,
    }
    dragStateRef.current = newDs
    setDragState(newDs)
  }, [])

  // Drag: global pointer handlers (only active while dragging)
  useEffect(() => {
    const draggingId = dragState?.draggingId
    if (!draggingId) return

    const handleMove = (e: PointerEvent) => {
      const container = parentRef.current
      const ds = dragStateRef.current
      if (!container || !ds) return
      const virtualItems = virtualizerRef.current.getVirtualItems()
      const dropTarget = computeDropTarget(
        e.clientY,
        container,
        displayNodesRef.current,
        virtualItems,
        ds.subtreeIds,
      )
      const newDs: DragState = {
        ...ds,
        mouseX: e.clientX,
        mouseY: e.clientY,
        dropTarget,
      }
      dragStateRef.current = newDs
      setDragState(newDs)
    }

    const handleUp = () => {
      const ds = dragStateRef.current
      if (ds?.dropTarget) {
        const { nodeId, position } = ds.dropTarget
        if (position === "before")
          moveNodeBefore(outlineDoc, ds.draggingId, nodeId)
        else if (position === "after")
          moveNodeAfter(outlineDoc, ds.draggingId, nodeId)
        else moveNodeAsLastChild(outlineDoc, ds.draggingId, nodeId)
      }
      dragStateRef.current = null
      setDragState(null)
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        dragStateRef.current = null
        setDragState(null)
      }
    }

    window.addEventListener("pointermove", handleMove)
    window.addEventListener("pointerup", handleUp)
    window.addEventListener("keydown", handleKeyDown)
    return () => {
      window.removeEventListener("pointermove", handleMove)
      window.removeEventListener("pointerup", handleUp)
      window.removeEventListener("keydown", handleKeyDown)
    }
    // outlineDoc is stable while a drag is in progress, so adding it to
    // deps doesn't cause listener churn.
  }, [dragState?.draggingId, outlineDoc])

  // Drag: auto-scroll
  useEffect(() => {
    const draggingId = dragState?.draggingId
    if (!draggingId) return
    const container = parentRef.current
    if (!container) return

    let rafId: number
    const scroll = () => {
      const ds = dragStateRef.current
      if (!ds) return
      const rect = container.getBoundingClientRect()
      const threshold = 60
      const maxSpeed = 8
      const mouseY = ds.mouseY
      if (mouseY - rect.top < threshold && mouseY >= rect.top) {
        const factor = 1 - (mouseY - rect.top) / threshold
        container.scrollTop -= maxSpeed * factor
      } else if (rect.bottom - mouseY < threshold && mouseY <= rect.bottom) {
        const factor = 1 - (rect.bottom - mouseY) / threshold
        container.scrollTop += maxSpeed * factor
      }
      rafId = requestAnimationFrame(scroll)
    }
    rafId = requestAnimationFrame(scroll)
    return () => cancelAnimationFrame(rafId)
  }, [dragState?.draggingId])

  // Memoized because Popover's effect is keyed on this object and calls
  // `refs.setPositionReference`, which schedules a floating-ui measurement.
  // A fresh object per render therefore re-ran that effect on every render of
  // this component — which is now every keystroke in a title — and showed up as
  // its own "Maximum update depth exceeded" in Popover.tsx during a burst of
  // row creation. Neither ref reads anything but the state in its dep list.
  const contextMenuVirtualRef: VirtualElement = useMemo(
    () => ({
      getBoundingClientRect: () => ({
        width: 0,
        height: 0,
        x: contextMenu.x,
        y: contextMenu.y,
        top: contextMenu.y,
        left: contextMenu.x,
        right: contextMenu.x,
        bottom: contextMenu.y,
      }),
    }),
    [contextMenu.x, contextMenu.y],
  )

  const iconPickerVirtualRef: VirtualElement = useMemo(
    () => ({
      getBoundingClientRect: () =>
        iconPicker.element?.getBoundingClientRect() ?? new DOMRect(),
    }),
    [iconPicker.element],
  )

  const handleContextMenu = (id: string, x: number, y: number) => {
    // First, and not negotiable: the panel acts on the row it was opened over,
    // so that row has to be the active one — it is the active row that mounts
    // the title editor the format actions dispatch into, and a panel acting on
    // a different row's editor would format the wrong text.
    setActiveId(id)
    setIconPicker((prev) => ({ ...prev, open: false }))
    setContextMenu({ open: true, x, y, nodeId: id })
  }

  // Keyboard twin of handleContextMenu. The active row is already the one the
  // panel must act on, so there is no setActiveId here — but the row has to be
  // *rendered* to be measured, and the virtualizer may have scrolled it out, so
  // scroll first and measure on the next frame.
  const openFormatPanelForActive = useCallback(() => {
    if (!activeId) return
    const idx = displayNodesRef.current.findIndex((n) => n.id === activeId)
    if (idx < 0) return
    virtualizerRef.current.scrollToIndex(idx, { align: "auto" })
    requestAnimationFrame(() => {
      const el = parentRef.current?.querySelector<HTMLElement>(
        `[data-node-id="${CSS.escape(activeId)}"]`,
      )
      const rect = el?.getBoundingClientRect()
      if (!rect) return
      setIconPicker((prev) => ({ ...prev, open: false }))
      setContextMenu({
        open: true,
        x: rect.left + 24,
        y: rect.top + rect.height / 2,
        nodeId: activeId,
        viaKeyboard: true,
      })
    })
  }, [activeId])

  const isFormatPanelKey = (e: React.KeyboardEvent) => {
    const binding = getBindings()["format.panel"]
    return !!binding && matchesBinding(e, binding)
  }

  const handleBulletClick = (id: string, element: HTMLElement) => {
    setContextMenu((prev) => ({ ...prev, open: false }))
    setIconPicker({ open: true, element, nodeId: id })
  }

  const applyStyle = (
    id: string,
    style: Partial<NodeStyle>,
    recursive: boolean,
    options?: { clearMarks?: boolean },
  ) => {
    if (recursive) updateStyleRecursive(outlineDoc, id, style, options)
    else updateStyle(outlineDoc, id, style, options)
  }

  /**
   * Runs a title command against the live editor for the row the panel was
   * opened over. Returns false only when there is no editor to run it in.
   *
   * There is no character range to guard any more, and no "did the title move
   * under us" check to make: the command reads `EditorState.selection`, which
   * is on the very document it is about to write to, so a remote edit arriving
   * mid-click moves the selection with the text instead of silently landing the
   * mark on different words.
   */
  const dispatchTitle = (command: Command): boolean => {
    // Only the active row's editor registers, and the panel makes the row it
    // was opened over active before it opens, so this is that row's view by
    // construction — the id is the assertion of that, not a lookup.
    const view = getTitleView(contextMenu.nodeId)
    if (!view) return false
    // Its own undo step — see the prop's comment.
    stopCapturing?.()
    // Every panel button comes through here, and none of them mean "arm this
    // for what I type next" — see overWholeTitle.
    if (!runTitleCommand(view, overWholeTitle(command))) return false
    // Nothing else tells the panel that storedMarks or the selection moved.
    notifyTitleViewChanged()
    return true
  }

  /**
   * Which layer a click means.
   *
   * Plain click: the text. With an editor mounted that is always answerable —
   * a range formats the range, a collapsed caret arms `storedMarks` for what
   * gets typed next — so a plain click never falls through to the row. That
   * silent fall-through is exactly what made "bold the word I selected" bold
   * the entire row.
   *
   * Shift+click: the row and its children, as it always has. This is the only
   * way to reach the NodeStyle layer while an editor is mounted, which is a
   * real (and stated) cost: styling a row with children *without* touching the
   * children is no longer reachable from the panel. On a childless row it is
   * the same write either way.
   */
  const rowNode = (): OutletNode | undefined =>
    nodes.find((n) => n.id === contextMenu.nodeId)

  const handleToggleFormat = (key: ToggleKey, recursive: boolean) => {
    const node = rowNode()
    if (!node) return
    const rowOn = key !== "code" && node.style[key] === true
    if (!recursive && dispatchTitle(toggleTitleMark(key, rowOn))) return
    // `code` is range-only — NodeStyle has no such field, and the panel
    // disables the button when there is no editor to hold the mark.
    if (key === "code") return
    applyStyle(node.id, { [key]: !rowOn }, recursive)
  }

  const handleClearFormat = (recursive: boolean) => {
    const node = rowNode()
    if (!node) return
    // The one action that always reaches both layers, whether or not an editor
    // is mounted: `clearMarks` drops every range mark on the title (styleOps →
    // clearTitleMarks) in the same transaction as the NodeStyle reset, so one
    // Cmd+Z takes both back and no formatting survives a "clear all".
    stopCapturing?.()
    applyStyle(
      node.id,
      {
        bold: undefined,
        italic: undefined,
        strikethrough: undefined,
        color: undefined,
        backgroundColor: undefined,
      },
      recursive,
      { clearMarks: true },
    )
  }

  const handleSetColor = (color: string | undefined, recursive: boolean) => {
    const node = rowNode()
    if (!node) return
    if (!recursive && dispatchTitle(setTitleValueMarks({ color }))) return
    applyStyle(node.id, { color }, recursive)
  }

  const handleSetBackground = (
    color: string | undefined,
    recursive: boolean,
  ) => {
    const node = rowNode()
    if (!node) return
    if (
      !recursive &&
      dispatchTitle(setTitleValueMarks({ backgroundColor: color }))
    ) {
      return
    }
    applyStyle(node.id, { backgroundColor: color }, recursive)
  }

  const handleSetFontFamily = (key: FontFamilyKey | undefined) => {
    // No row-level equivalent: NodeStyle has no font family, which is why the
    // panel disables these buttons without an editor.
    dispatchTitle(setTitleValueMarks({ fontFamily: key }))
  }

  const handleApplyPreset = (
    preset: { color: string; backgroundColor: string },
    recursive: boolean,
  ) => {
    const node = rowNode()
    if (!node) return
    const storable =
      isStorableColor(preset.color) && isStorableColor(preset.backgroundColor)
    if (
      !recursive &&
      storable &&
      dispatchTitle(
        // One command, so the pair is one transaction and one undo step.
        setTitleValueMarks({
          color: preset.color,
          backgroundColor: preset.backgroundColor,
        }),
      )
    ) {
      return
    }
    applyStyle(
      node.id,
      { color: preset.color, backgroundColor: preset.backgroundColor },
      recursive,
    )
    setContextMenu((prev) => ({ ...prev, open: false }))
    parentRef.current?.focus()
  }

  const handleCopyMarkdown = () => {
    const nodeId = contextMenu.nodeId
    setContextMenu((prev) => ({ ...prev, open: false }))
    if (!nodeId) return
    copySubtreeAsMarkdown(outlineDoc, nodeId).catch((err) =>
      console.error("Copy as Markdown failed:", err),
    )
  }

  const handleSelectIcon = (name: string) => {
    if (!iconPicker.nodeId) return
    updateStyle(outlineDoc, iconPicker.nodeId, { icon: name })
    setIconPicker((prev) => ({ ...prev, open: false }))
  }

  const handleRemoveIcon = () => {
    if (!iconPicker.nodeId) return
    updateStyle(outlineDoc, iconPicker.nodeId, {
      icon: undefined,
      iconColor: undefined,
    })
    setIconPicker((prev) => ({ ...prev, open: false }))
  }

  const handleSelectIconColor = (color: string) => {
    if (!iconPicker.nodeId) return
    updateStyle(outlineDoc, iconPicker.nodeId, { iconColor: color })
  }

  const contextMenuNode = nodes.find((n) => n.id === contextMenu.nodeId)
  const iconPickerNode = nodes.find((n) => n.id === iconPicker.nodeId)

  // What the buttons report. Defined means "there is a title editor and this
  // is what its selection carries"; undefined means "no editor — the panel is
  // editing the row style", which the panel says out loud in its hint and its
  // button tooltips rather than discovering it after the click.
  //
  // Layered over the row style inside titleSelectionAttributes: a range in a
  // bold row is bold with no mark saying so.
  const selectionAttributes: MarkAttributes | undefined = (() => {
    if (!contextMenu.open || !contextMenuNode) return undefined
    return titleSelectionAttributes(
      getTitleView(contextMenu.nodeId),
      contextMenuNode.style,
    )
  })()

  if (nodes.length === 0) {
    return (
      <div className={styles.wrapper}>
        <div className={styles.emptyState}>
          <button
            onClick={() => {
              const id = createNode(outlineDoc, null)
              setActiveId(id)
              setMode("insert", id)
            }}
            className={styles.startButton}
          >
            <Trans>Start outlining</Trans>
          </button>
        </div>
      </div>
    )
  }

  // Drop indicator position (line for before/after; null for "into" which uses row highlight)
  const dropIndicatorY = (() => {
    const dt = dragState?.dropTarget
    if (!dt || dt.position === "into") return null
    const vItems = rowVirtualizer.getVirtualItems()
    const vItem = vItems.find((v) => displayNodes[v.index]?.id === dt.nodeId)
    if (!vItem) return null
    return dt.position === "before" ? vItem.start : vItem.start + vItem.size
  })()

  const dropIntoNodeId =
    dragState?.dropTarget?.position === "into"
      ? dragState.dropTarget.nodeId
      : null

  // Drag overlay
  const draggingNode = dragState
    ? displayNodes.find((n) => n.id === dragState.draggingId)
    : null
  const containerRect = dragState
    ? parentRef.current?.getBoundingClientRect()
    : null

  return (
    <div className={styles.wrapper}>
      <div className={styles.searchBar}>
        <input
          className={styles.searchInput}
          placeholder={t`Filter...`}
          value={filterText}
          onChange={(e) => changeFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              changeFilter("")
              e.preventDefault()
            }
            e.stopPropagation()
          }}
        />
        {filterText && (
          <button className={styles.clearBtn} onClick={() => changeFilter("")}>
            ×
          </button>
        )}
      </div>
      <div
        ref={(el) => {
          parentRef.current = el
          if (containerRef)
            (
              containerRef as React.MutableRefObject<HTMLDivElement | null>
            ).current = el
        }}
        className={styles.container}
        onKeyDown={(e) => {
          // The title editor's keymap runs first (its listener is on the
          // contenteditable, this handler is delegated to the React root) and
          // ProseMirror calls preventDefault without stopPropagation. Without
          // this line every chord the editor claims — Enter, Escape, Cmd+B,
          // Cmd+Z — fires a second time here, toggling itself back off.
          if (e.defaultPrevented) return
          if (filterText) {
            if (e.key === "Escape") {
              changeFilter("")
              e.preventDefault()
            }
            return
          }
          // Dispatched here rather than from outlineKeyboard's handler map: the
          // panel's open state lives in this component, and threading a
          // callback up through useOutline to reach it again is more wiring
          // than the one binding is worth. It is still a registry entry, so it
          // is listed in the shortcuts dialog and remappable like the rest.
          if (mode === "nav" && isFormatPanelKey(e)) {
            e.preventDefault()
            openFormatPanelForActive()
            return
          }
          handleKeyDown(e)
        }}
        onPaste={handlePasteEvent}
        tabIndex={0}
      >
        {displayNodes.length === 0 && filterText ? (
          <div
            className={styles.noResults}
          >{t`No results for "${filterText}"`}</div>
        ) : (
          <div
            className={styles.virtualList}
            style={{ height: `${rowVirtualizer.getTotalSize()}px` }}
          >
            {rowVirtualizer.getVirtualItems().map((virtualRow) => {
              const node = displayNodes[virtualRow.index]
              if (!node) return null
              return (
                <div
                  key={node.id}
                  data-node-id={node.id}
                  className={
                    node.id === dropIntoNodeId
                      ? `${styles.virtualRow} ${styles.dropInto}`
                      : styles.virtualRow
                  }
                  style={{
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  <OutlineRow
                    node={node}
                    isActive={node.id === activeId}
                    mode={mode}
                    outlineDoc={outlineDoc}
                    undoManager={undoManager}
                    onExitInsert={exitInsert}
                    onMoveActive={moveActive}
                    onRowClick={(id) => setActiveId(id)}
                    onRowDblClick={(id) => {
                      setActiveId(id)
                      // Name the row explicitly: setActiveId only lands on the
                      // next render, so without it the mode change names the
                      // previously active row.
                      setMode("insert", id)
                    }}
                    onRowContextMenu={handleContextMenu}
                    onBulletClick={handleBulletClick}
                    onToggleCollapse={(id) => toggleCollapse(outlineDoc, id)}
                    onDragHandlePointerDown={startDrag}
                    isDragging={dragState?.subtreeIds.has(node.id)}
                    formatPanelOpen={
                      contextMenu.open && contextMenu.nodeId === node.id
                    }
                  />
                </div>
              )
            })}
            {dropIndicatorY !== null && (
              <div
                className={styles.dropIndicator}
                style={{ top: dropIndicatorY - 1 }}
              />
            )}
          </div>
        )}
      </div>

      {draggingNode && containerRect && (
        <div
          className={styles.dragOverlay}
          style={{
            top: dragState!.mouseY - 16,
            left: containerRect.left,
            width: containerRect.width,
          }}
        >
          <span>{draggingNode.title || t`Untitled`}</span>
        </div>
      )}

      <Popover
        open={contextMenu.open}
        onOpenChange={(open) => {
          setContextMenu((prev) => ({ ...prev, open }))
          // Escape dismisses the popover through floating-ui's useDismiss, which
          // does not restore focus. Only for a keyboard open: a mouse close
          // would be stealing focus back from wherever the user just clicked.
          if (!open && contextMenu.viaKeyboard) parentRef.current?.focus()
        }}
        virtualRef={contextMenuVirtualRef}
        placement="right-start"
      >
        {contextMenuNode && (
          <FormatPanel
            autoFocus={contextMenu.viaKeyboard}
            nodeStyle={contextMenuNode.style}
            hasChildren={contextMenuNode.hasChildren}
            selectionAttributes={selectionAttributes}
            onToggle={handleToggleFormat}
            onClearFormat={handleClearFormat}
            onSetColor={handleSetColor}
            onSetBackground={handleSetBackground}
            onSetFontFamily={handleSetFontFamily}
            onApplyPreset={handleApplyPreset}
            onCopyMarkdown={handleCopyMarkdown}
            templates={templates}
            defaultChildTemplateId={
              contextMenuNode.data?.defaultChildTemplateId as string | undefined
            }
            onSetDefaultChildTemplate={(id) => {
              if (contextMenu.nodeId)
                setDefaultChildTemplate(outlineDoc, contextMenu.nodeId, id)
            }}
          />
        )}
      </Popover>

      <Popover
        open={iconPicker.open}
        onOpenChange={(open) => setIconPicker((prev) => ({ ...prev, open }))}
        virtualRef={iconPickerVirtualRef}
        placement="right-start"
      >
        {iconPickerNode && (
          <IconPickerPanel
            nodeStyle={iconPickerNode.style}
            onSelectIcon={handleSelectIcon}
            onRemoveIcon={handleRemoveIcon}
            onSelectColor={handleSelectIconColor}
          />
        )}
      </Popover>
    </div>
  )
}
