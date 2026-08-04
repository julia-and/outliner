import React, { useRef, useState, useEffect, useCallback } from "react"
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
import { db } from "../db"
import { getNodesMap, setTitleAndMarks } from "../nodeOps"
import { applyMark, effectiveAttributes, queryRange } from "../titleMarks"
import { getTitleSelection } from "../titleSelection"
import { subtreeToMarkdown, PMJson } from "../utils/markdownExport"
import { createMarkdownSerializer } from "../editor/markdownSerializer"
import type { FontFamilyKey } from "../utils/fonts"
import styles from "./OutlineView.module.css"
import { MarkAttributes, NodeStyle, NodeYRecord, OutletNode } from "../types"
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
    const nodesMap = new Map(getNodesMap(outlineDoc).entries())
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

interface OutlineViewProps {
  outlineDoc: Y.Doc
  nodes: OutletNode[]
  activeId: string | null
  mode: "nav" | "insert"
  setActiveId: (id: string) => void
  // `forId` names the row the mode change is for. Without it, entering insert
  // mode snapshots the *previously* active row's title, so a double-click
  // followed by Escape restores the wrong title onto the wrong row.
  setMode: (mode: "nav" | "insert", forId?: string) => void
  updateTitle: (id: string, title: string) => void
  handleKeyDown: (e: React.KeyboardEvent | KeyboardEvent) => void
  handlePasteEvent: (e: React.ClipboardEvent) => void
  // Closes the undo manager's capture group. It merges by elapsed time only
  // (captureTimeout 500), so without this a mark written from the panel joins
  // the undo step of whatever was typed just before it.
  stopCapturing?: () => void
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
  updateTitle,
  handleKeyDown,
  handlePasteEvent,
  stopCapturing,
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
    // The range the panel formats, frozen at open time. The module-level
    // selection is cleared as soon as the row leaves insert mode — including
    // by the panel's own actions, which drop to nav mode to make the mark
    // visible — so reading it live would let the first click work and every
    // one after it silently fall through to the row style.
    selection: { from: number; to: number; title: string } | null
  }>({ open: false, x: 0, y: 0, nodeId: null, selection: null })
  const [iconPicker, setIconPicker] = useState<{
    open: boolean
    element: HTMLElement | null
    nodeId: string | null
  }>({ open: false, element: null, nodeId: null })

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

  const contextMenuVirtualRef: VirtualElement = {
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
  }

  const iconPickerVirtualRef: VirtualElement = {
    getBoundingClientRect: () =>
      iconPicker.element?.getBoundingClientRect() ?? new DOMRect(),
  }

  const handleContextMenu = (id: string, x: number, y: number) => {
    // Read the selection before anything else: setActiveId clears it when the
    // right-click lands on a row other than the one being edited, which is
    // exactly the case where it belongs to the wrong row.
    const record = getNodesMap(outlineDoc).get(id)
    const live = record ? getTitleSelection(id, record.title) : null
    const selection =
      live && live.from !== live.to
        ? {
            from: Math.min(live.from, live.to),
            to: Math.max(live.from, live.to),
            title: live.title,
          }
        : null
    // The panel acts on the row it was opened over, so that row must also
    // become the active one — otherwise a format action would apply the
    // selection's character offsets to whatever row was active before.
    setActiveId(id)
    setIconPicker((prev) => ({ ...prev, open: false }))
    setContextMenu({ open: true, x, y, nodeId: id, selection })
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

  // The range the format actions apply to, or null when the panel was opened
  // without a selection in this row's title.
  //
  // The range comes from the module-level title selection, never from the
  // input: the right mousedown moves the caret, so by the time `contextmenu`
  // fires the DOM selection is already collapsed. handleContextMenu froze the
  // one recorded while the user still had it, and it is used only while it
  // still matches the title as it now reads — a remote edit landing in
  // between would otherwise silently move the mark onto different words.
  const markTarget = (): {
    id: string
    record: NodeYRecord
    from: number
    to: number
  } | null => {
    const id = contextMenu.nodeId
    const selection = contextMenu.selection
    if (!id || !selection) return null
    const record = getNodesMap(outlineDoc).get(id)
    if (!record || record.title !== selection.title) return null
    const { from, to } = selection
    if (from >= to || to > record.title.length) return null
    return { id, record, from, to }
  }

  // Writes `patch` over the live selection. Returns false when there is no
  // range, which is the caller's signal to fall back to the row-level style.
  const applyToSelection = (patch: Partial<MarkAttributes>): boolean => {
    const target = markTarget()
    if (!target) return false
    const { id, record, from, to } = target
    const marks = applyMark(record.titleMarks, from, to, patch)
    // Its own undo step — see the prop's comment.
    stopCapturing?.()
    setTitleAndMarks(outlineDoc, id, record.title, marks)
    // Nothing is styled inside the <input>, so leave insert mode: the row
    // re-renders as segments and the change becomes visible.
    setMode("nav")
    return true
  }

  const handleToggleFormat = (key: ToggleKey, recursive: boolean) => {
    const target = markTarget()
    if (target) {
      // Read both layers, exactly as the Cmd+B path in outlineKeyboard does.
      // Reading the mark alone would see "not bold" inside a bold row and
      // write `bold: true`, which changes nothing the user can see.
      const current = effectiveAttributes(
        target.record.style,
        queryRange(target.record.titleMarks, target.from, target.to),
      )
      // Turning an attribute off is `false` when the row style has it on —
      // an explicit override — and `undefined` otherwise, which drops the
      // attribute instead of storing a redundant negation.
      const rowOn = key !== "code" && target.record.style?.[key] === true
      const next = current[key] === true ? (rowOn ? false : undefined) : true
      applyToSelection({ [key]: next })
      return
    }
    if (!contextMenu.nodeId) return
    // `code` is range-only — NodeStyle has no such field, and the panel
    // disables the button without a selection.
    if (key === "code") return
    const node = nodes.find((n) => n.id === contextMenu.nodeId)
    if (node) {
      applyStyle(contextMenu.nodeId, { [key]: !node.style[key] }, recursive)
    }
  }

  const handleClearFormat = (recursive: boolean) => {
    if (!contextMenu.nodeId) return
    // The one action that reaches both layers. It lives in a popover, where
    // the selection is always collapsed, so the range path above would never
    // fire and the marks would survive a "clear all".
    stopCapturing?.()
    applyStyle(
      contextMenu.nodeId,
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
    if (applyToSelection({ color })) return
    if (!contextMenu.nodeId) return
    applyStyle(contextMenu.nodeId, { color }, recursive)
  }

  const handleSetBackground = (
    color: string | undefined,
    recursive: boolean,
  ) => {
    if (applyToSelection({ backgroundColor: color })) return
    if (!contextMenu.nodeId) return
    applyStyle(contextMenu.nodeId, { backgroundColor: color }, recursive)
  }

  const handleSetFontFamily = (key: FontFamilyKey | undefined) => {
    applyToSelection({ fontFamily: key })
  }

  const handleApplyPreset = (
    preset: { color: string; backgroundColor: string },
    recursive: boolean,
  ) => {
    if (!contextMenu.nodeId) return
    // Presets stay row-level even with a selection: their colors are
    // `var(--preset-*)` tokens, which are not members of COLOR_PALETTE and
    // would be stripped by normalize() if written as a range mark.
    applyStyle(
      contextMenu.nodeId,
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

  // What the selected range actually looks like, so the panel's buttons
  // report the selection rather than the row. Undefined means "no range",
  // which is what tells the panel it is editing the row style instead.
  // Layered over the row style: a range inside a bold row is bold even with
  // no mark saying so, and a button that ignored that would read "off" over
  // visibly bold text.
  const selectionAttributes: MarkAttributes | undefined = (() => {
    if (!contextMenu.open) return undefined
    const target = markTarget()
    if (!target) return undefined
    return effectiveAttributes(
      target.record.style,
      queryRange(target.record.titleMarks, target.from, target.to),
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
          onChange={(e) => setFilterText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setFilterText("")
              e.preventDefault()
            }
            e.stopPropagation()
          }}
        />
        {filterText && (
          <button className={styles.clearBtn} onClick={() => setFilterText("")}>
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
          if (filterText) {
            if (e.key === "Escape") {
              setFilterText("")
              e.preventDefault()
            }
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
                    onRowClick={(id) => setActiveId(id)}
                    onRowDblClick={(id) => {
                      setActiveId(id)
                      // Name the row explicitly: setActiveId only lands on the
                      // next render, so without it the mode change snapshots
                      // the previously active row's title.
                      setMode("insert", id)
                    }}
                    onRowContextMenu={handleContextMenu}
                    onUpdateTitle={updateTitle}
                    onBulletClick={handleBulletClick}
                    onToggleCollapse={(id) => toggleCollapse(outlineDoc, id)}
                    onDragHandlePointerDown={startDrag}
                    isDragging={dragState?.subtreeIds.has(node.id)}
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
        onOpenChange={(open) => setContextMenu((prev) => ({ ...prev, open }))}
        virtualRef={contextMenuVirtualRef}
        placement="right-start"
      >
        {contextMenuNode && (
          <FormatPanel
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
