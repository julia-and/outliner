import React, { useEffect, useMemo, useRef } from "react"
import classNames from "classnames"
import { ChevronRight, ChevronDown, GripVertical } from "lucide-react"
import { OutletNode, Segment, TitleMark } from "../types"
import { toSegments } from "../titleMarks"
import {
  captureTitleSelection,
  useTitleEditCapture,
} from "../hooks/titleEditCapture"
import { fontStack } from "../utils/fonts"
import { NodeIcon } from "./NodeIcon"
import styles from "./OutlineRow.module.css"

// --- Shared title rendering -------------------------------------------------
//
// Two branches show a title: an <input> while it is being edited, and a <span>
// of formatted segments the rest of the time. They must measure the same
// height — OutlineView's virtualizer uses a constant `estimateSize: () => 32`
// and never calls `measureElement`, so a taller span overlaps its neighbours
// and `computeDropTarget` reads stale geometry. The height parity lives in
// CSS (a fixed line-height on .row, a non-growing one on the segments) and is
// commented there; both branches were measured at 32px in Chromium across
// plain, bold/italic/strike, code, serif, rounded and mixed-segment titles.

interface TitleSegmentsProps extends Omit<
  React.HTMLAttributes<HTMLSpanElement>,
  "title" | "children"
> {
  title: string
  marks?: TitleMark[]
  /**
   * Row-level strikethrough. Passed in rather than left on an ancestor
   * because `text-decoration` cannot be switched off by a descendant, and a
   * `strikethrough: false` mark has to be able to do exactly that.
   */
  strikethrough?: boolean
}

/**
 * A title rendered as formatted segments. Bold/italic/strikethrough/code use
 * semantic tags so a screen reader announces the formatting; colour,
 * background and font family have no semantic equivalent and stay inline CSS.
 */
export const TitleSegments = ({
  title,
  marks,
  className,
  strikethrough,
  ...rest
}: TitleSegmentsProps) => {
  const segments = useMemo(() => toSegments(title, marks), [title, marks])

  return (
    <span {...rest} className={classNames(styles.segments, className)}>
      {segments.length === 0
        ? // An empty inline formatting context collapses to a zero-height
          // line box, which would make an untitled row shorter than the
          // input branch. A zero-width space keeps the line box alive.
          "\u200B"
        : segments.map((segment, index) =>
            renderSegment(segment, index, strikethrough === true),
          )}
    </span>
  )
}

function renderSegment(
  segment: Segment,
  key: number,
  rowStrikethrough: boolean,
): React.ReactNode {
  const a = segment.attributes

  // `false` on a mark is an explicit override of the row-level NodeStyle,
  // which reaches the segment by inheritance, so it needs a real declaration
  // rather than the absence of one.
  const style: React.CSSProperties = {}
  if (a?.color) style.color = a.color
  if (a?.backgroundColor) style.backgroundColor = a.backgroundColor
  if (a?.fontFamily) style.fontFamily = fontStack(a.fontFamily)
  if (a?.bold === false) style.fontWeight = 400
  if (a?.italic === false) style.fontStyle = "normal"

  let content: React.ReactNode = segment.insert
  if (a?.code) content = <code className={styles.segmentCode}>{content}</code>
  if (a?.strikethrough ?? rowStrikethrough) content = <s>{content}</s>
  if (a?.italic) content = <em>{content}</em>
  if (a?.bold) content = <strong>{content}</strong>

  const hasStyle = Object.keys(style).length > 0
  return (
    <span
      key={key}
      className={styles.segment}
      style={hasStyle ? style : undefined}
    >
      {content}
    </span>
  )
}

// --- Row --------------------------------------------------------------------

interface OutlineRowProps {
  node: OutletNode
  isActive: boolean
  mode: "nav" | "insert"
  onRowClick: (id: string) => void
  onRowDblClick: (id: string) => void
  onRowContextMenu: (id: string, x: number, y: number) => void
  onUpdateTitle: (id: string, title: string) => void
  onBulletClick: (id: string, element: HTMLElement) => void
  onToggleCollapse: (id: string) => void
  onDragHandlePointerDown: (id: string, e: React.PointerEvent) => void
  isDragging?: boolean
}

export const OutlineRow = ({
  node,
  isActive,
  mode,
  onRowClick,
  onRowDblClick,
  onRowContextMenu,
  onUpdateTitle,
  onBulletClick,
  onToggleCollapse,
  onDragHandlePointerDown,
  isDragging,
}: OutlineRowProps) => {
  const inputRef = useRef<HTMLInputElement>(null)
  const editing = isActive && mode === "insert"

  useEffect(() => {
    if (editing && inputRef.current) {
      // No setSelectionRange here: a freshly mounted input already reports
      // the caret at the end, and forcing it destroys the caret position
      // that survives a nav round-trip.
      inputRef.current.focus()
    }
  }, [editing])

  useTitleEditCapture(inputRef, node.id, editing)

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    onRowContextMenu(node.id, e.clientX, e.clientY)
  }

  const recordSelection = () => captureTitleSelection(inputRef.current, node.id)

  const s = node.style

  const rowStyle: React.CSSProperties = {
    fontWeight: s.bold ? 700 : undefined,
    fontStyle: s.italic ? "italic" : undefined,
    color: s.color,
    backgroundColor: s.backgroundColor,
  }

  return (
    <div
      className={classNames(
        styles.row,
        isActive && styles.active,
        isDragging && styles.dragging,
      )}
      style={rowStyle}
      onClick={() => onRowClick(node.id)}
      onDoubleClick={() => onRowDblClick(node.id)}
      onContextMenu={handleContextMenu}
    >
      <div
        className={styles.mainColumn}
        style={{ paddingLeft: `${node.depth * 16}px` }}
      >
        <button
          className={classNames(
            styles.caret,
            node.hasChildren && styles.caretVisible,
          )}
          onClick={(e) => {
            e.stopPropagation()
            if (node.hasChildren) onToggleCollapse(node.id)
          }}
          tabIndex={-1}
        >
          {node.hasChildren &&
            (node.collapsed ? (
              <ChevronRight size={12} />
            ) : (
              <ChevronDown size={12} />
            ))}
        </button>
        <button
          className={classNames(
            styles.bullet,
            node.hasChildren && !s.icon && styles.hasChildren,
            s.icon && styles.bulletIcon,
          )}
          onClick={(e) => {
            e.stopPropagation()
            onBulletClick(node.id, e.currentTarget)
          }}
          tabIndex={-1}
          style={
            s.icon
              ? { color: s.iconColor ?? "var(--text-secondary)" }
              : undefined
          }
        >
          {s.icon && <NodeIcon name={s.icon} size={14} />}
        </button>
        {editing ? (
          <input
            className={styles.input}
            style={{
              textDecoration: s.strikethrough ? "line-through" : undefined,
            }}
            ref={inputRef}
            value={node.title}
            onChange={(e) => onUpdateTitle(node.id, e.target.value)}
            // The only place the live title selection is captured. Mousedown
            // runs before the browser collapses the range on a right-click,
            // which is the whole reason it is here.
            onSelect={recordSelection}
            onMouseDown={recordSelection}
            onKeyUp={recordSelection}
          />
        ) : (
          <TitleSegments
            title={node.title}
            marks={node.titleMarks}
            className={styles.rowTitle}
            strikethrough={s.strikethrough}
          />
        )}
      </div>
      <button
        className={styles.dragHandle}
        onPointerDown={(e) => {
          e.stopPropagation()
          onDragHandlePointerDown(node.id, e)
        }}
        tabIndex={-1}
      >
        <GripVertical size={14} />
      </button>
    </div>
  )
}
