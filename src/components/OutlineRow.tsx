import React, { useMemo, useRef } from "react"
import classNames from "classnames"
import { t } from "@lingui/core/macro"
import type * as Y from "yjs"
import { ChevronRight, ChevronDown, GripVertical } from "lucide-react"
import { OutletNode, Segment, TitleMark } from "../types"
import { toSegments } from "../titleMarks"
import { indentNode, outdentNode } from "../nodeOps"
import { fontStack } from "../utils/fonts"
import { localColorVars } from "../utils/palette"
import {
  activateTitleLink,
  findLinks,
  LINK_ATTR,
  LINK_CLASS,
} from "../utils/links"
import { NodeIcon } from "./NodeIcon"
import type { TitleToggleKey } from "../titleCommands"
import { getTitleView } from "../titleViewRegistry"
import { TitleEditor, TitleKeyHandlers } from "./TitleEditor"
import styles from "./OutlineRow.module.css"

// --- Shared title rendering -------------------------------------------------
//
// Two branches show a title: a ProseMirror view on the active row, and a
// <span> of formatted segments on every other one. They must measure the same
// height — OutlineView's virtualizer uses a constant `estimateSize: () => 32`
// and never calls `measureElement`, so a taller branch overlaps its neighbours
// and `computeDropTarget` reads stale geometry. The height parity lives in
// CSS (a fixed line-height on .row, a non-growing one on the segments and on
// the editor's inline boxes) and is commented there; both branches were
// measured at 32px in Chromium across plain, bold/italic/strike, code, serif,
// rounded and mixed-segment titles.
//
// Only one view is ever mounted. `titleSegments` over 2000 rows costs ~1ms, so
// the static branch is free; a ProseMirror view per row is not.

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
    <span
      {...rest}
      className={classNames(styles.segments, className)}
      // One handler for every link in this title. It sits here rather than on
      // each <a> so the editor branch can use the identical function on its
      // host element, and because stopping a Cmd+click here is what keeps it
      // from also reaching the row's own onClick.
      onClick={activateTitleLink}
    >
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

/**
 * Wraps the link-looking runs of one segment's text in anchors.
 *
 * ponytail: per segment, not per title. `toSegments` splits at every mark
 * boundary, so a URL whose first half is bold is two segments and linkifies as
 * neither. Detecting over the whole title and intersecting the ranges back onto
 * the segments is the fix, and it is worth writing the first time someone
 * actually formats half of a URL.
 */
function linkify(text: string): React.ReactNode {
  const links = findLinks(text)
  if (links.length === 0) return text

  const out: React.ReactNode[] = []
  let at = 0
  for (const [index, link] of links.entries()) {
    if (link.from > at) out.push(text.slice(at, link.from))
    out.push(
      <a
        key={index}
        href={link.href}
        title={link.href}
        className={LINK_CLASS}
        target="_blank"
        rel="noopener noreferrer"
        {...{ [LINK_ATTR]: "" }}
      >
        {link.text}
      </a>,
    )
    at = link.to
  }
  if (at < text.length) out.push(text.slice(at))
  return out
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
  const style: React.CSSProperties = {
    // Republished for any link or code chip inside this segment — see
    // localColorVars. Emitted before the paint below so neither can shadow it.
    ...localColorVars(a?.color, a?.backgroundColor),
  }
  if (a?.color) style.color = a.color
  if (a?.backgroundColor) style.backgroundColor = a.backgroundColor
  if (a?.fontFamily) style.fontFamily = fontStack(a.fontFamily)
  if (a?.bold === false) style.fontWeight = 400
  if (a?.italic === false) style.fontStyle = "normal"

  let content: React.ReactNode = linkify(segment.insert)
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
  /** The outline doc, for the title fragment the active row binds to. */
  outlineDoc: Y.Doc
  /**
   * The outline's single undo manager. Optional, and only for restoring the
   * caret across a Cmd+Z — undo itself is doc-scoped and reaches the title
   * through INSERT_HANDLERS whether this is passed or not.
   */
  undoManager?: Y.UndoManager
  isActive: boolean
  mode: "nav" | "insert"
  onRowClick: (id: string) => void
  onRowDblClick: (id: string) => void
  onRowContextMenu: (id: string, x: number, y: number) => void
  onBulletClick: (id: string, element: HTMLElement) => void
  onToggleCollapse: (id: string) => void
  onDragHandlePointerDown: (id: string, e: React.PointerEvent) => void
  /**
   * Leave insert mode: Enter, Escape, and the editor being destroyed out from
   * under an active row (the virtualizer scrolling it out of its window).
   */
  onExitInsert: () => void
  /**
   * An arrow pressed with the caret already at the first/last character.
   * Return true when the active row moved. Without it, a boundary arrow is
   * left unclaimed and the caret simply stays put.
   */
  onMoveActive?: (direction: "up" | "down") => boolean
  isDragging?: boolean
  /**
   * This row's context menu is open. One formatting surface at a time: an
   * explicit right-click is the more specific request, so the panel wins and
   * the selection toolbar stands down.
   */
  formatPanelOpen?: boolean
}

export const OutlineRow = ({
  node,
  outlineDoc,
  undoManager,
  isActive,
  mode,
  onRowClick,
  onRowDblClick,
  onRowContextMenu,
  onBulletClick,
  onToggleCollapse,
  onDragHandlePointerDown,
  onExitInsert,
  onMoveActive,
  isDragging,
  formatPanelOpen,
}: OutlineRowProps) => {
  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    onRowContextMenu(node.id, e.clientX, e.clientY)
  }

  const s = node.style

  // Telling the three ways a title editor can go away apart.
  //
  // Only one of them means "leave insert mode": the virtualizer scrolling the
  // active row out of its window, which destroys the editor with nobody having
  // asked to stop editing. The other two must be ignored —
  //
  //  - deactivation, which re-renders this row with isActive=false *before* the
  //    cleanup runs, so the ref below already says false; and
  //  - StrictMode's simulated remount, which tears the editor down and rebuilds
  //    it inside one commit while the row stays active. That one is not
  //    hypothetical: it made every Enter (add sibling) land in nav mode with an
  //    empty title and no caret, in dev only.
  //
  // Hence the deferred check: by the time a microtask runs, a StrictMode
  // remount has already re-registered its view, and a real unmount has not.
  const activeRef = useRef(isActive)
  activeRef.current = isActive
  const handleEditorDestroyed = () => {
    if (!activeRef.current) return
    queueMicrotask(() => {
      if (activeRef.current && !getTitleView(node.id)) onExitInsert()
    })
  }

  const handlers: TitleKeyHandlers = {
    exitInsert: onExitInsert,
    indent: () => indentNode(outlineDoc, node.id),
    outdent: () => outdentNode(outlineDoc, node.id),
    moveActive: onMoveActive,
    rowStyleOn: (key: TitleToggleKey) => key !== "code" && s[key] === true,
  }

  const rowStyle: React.CSSProperties = {
    fontWeight: s.bold ? 700 : undefined,
    fontStyle: s.italic ? "italic" : undefined,
    color: s.color,
    backgroundColor: s.backgroundColor,
    ...localColorVars(s.color, s.backgroundColor),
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
        {isActive ? (
          // Mounted whenever the row is active, not only while editing:
          // `editable: false` in nav mode still leaves the format panel a
          // live selection to act on, and swapping branches on every mode
          // change would cost the caret.
          <TitleEditor
            doc={outlineDoc}
            nodeId={node.id}
            editable={mode === "insert"}
            handlers={handlers}
            undoManager={undoManager}
            registerAsActive
            suppressToolbar={formatPanelOpen}
            onDestroy={handleEditorDestroyed}
            ariaLabel={t`Item title`}
            className={classNames(
              styles.pmTitle,
              s.strikethrough && styles.pmStruck,
            )}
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
