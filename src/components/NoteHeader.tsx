import React, { useLayoutEffect, useRef, useState } from "react"
import { t } from "@lingui/core/macro"
import { OutletNode, NodeStyle } from "../types"
import { NodeIcon } from "./NodeIcon"
import { IconPickerPanel } from "./IconPickerPanel"
import { Popover } from "./Popover"
import {
  captureTitleSelection,
  useTitleEditCapture,
} from "../hooks/titleEditCapture"
import { TitleSegments } from "./OutlineRow"
import styles from "./NoteHeader.module.css"

interface NoteHeaderProps {
  node: OutletNode
  onUpdateTitle: (id: string, title: string) => void
  onUpdateStyle: (id: string, style: Partial<NodeStyle>) => void
  syncStyle?: boolean
}

interface CaretPoint {
  container: Node
  offset: number
}

function caretPoint(x: number, y: number): CaretPoint | null {
  if (typeof document.caretPositionFromPoint === "function") {
    const position = document.caretPositionFromPoint(x, y)
    if (!position) return null
    return { container: position.offsetNode, offset: position.offset }
  }
  // WebKit only ever shipped the older spelling.
  if (typeof document.caretRangeFromPoint === "function") {
    const range = document.caretRangeFromPoint(x, y)
    if (!range) return null
    return { container: range.startContainer, offset: range.startOffset }
  }
  return null
}

/**
 * The character offset in `root`'s text that the point (x, y) falls on.
 * Returns null when the point is not on text inside `root`.
 */
function caretOffsetFromPoint(
  root: HTMLElement,
  x: number,
  y: number,
): number | null {
  const point = caretPoint(x, y)
  if (!point) return null
  const { container, offset } = point

  if (container.nodeType !== Node.TEXT_NODE) return null
  if (!root.contains(container)) return null

  // The title is split across one text node per segment, so the offset is
  // local; walk the preceding text nodes to make it absolute.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let total = 0
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (text === container) return total + offset
    total += text.nodeValue?.length ?? 0
  }
  return null
}

export const NoteHeader = ({
  node,
  onUpdateTitle,
  onUpdateStyle,
  syncStyle = true,
}: NoteHeaderProps) => {
  const [pickerOpen, setPickerOpen] = useState(false)
  // The header input has no mode and no isActive, so focus is what decides
  // between the editable input and the formatted span.
  const [focused, setFocused] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const caretRef = useRef<number | null>(null)
  const s = node.style

  useLayoutEffect(() => {
    if (!focused) return
    const input = inputRef.current
    if (!input) return
    input.focus()
    // A freshly mounted input puts the caret at the end, so a click halfway
    // through the title would jump to the end. caretRef holds the offset the
    // mousedown handler resolved from the click point.
    const caret = caretRef.current
    caretRef.current = null
    if (caret !== null) input.setSelectionRange(caret, caret)
  }, [focused])

  useTitleEditCapture(inputRef, node.id, focused)

  const recordSelection = () => captureTitleSelection(inputRef.current, node.id)

  const handleTitleMouseDown = (e: React.MouseEvent<HTMLSpanElement>) => {
    if (e.button !== 0) return
    // Focus and the caret are both restored by hand below, so stop the
    // browser from starting a selection on a span that is about to unmount.
    e.preventDefault()
    caretRef.current = node.title
      ? caretOffsetFromPoint(e.currentTarget, e.clientX, e.clientY)
      : 0
    setFocused(true)
  }

  const containerStyle = syncStyle
    ? {
        color: s.color,
        backgroundColor: s.backgroundColor,
      }
    : undefined

  const titleStyle = syncStyle
    ? {
        fontWeight: s.bold ? 700 : undefined,
        fontStyle: s.italic ? "italic" : undefined,
        textDecoration: s.strikethrough ? "line-through" : undefined,
      }
    : undefined

  return (
    <div className={styles.header} style={containerStyle}>
      <Popover
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        placement="bottom-start"
        trigger={
          <button
            className={styles.iconBtn}
            title={t`Change icon`}
            style={
              s.icon
                ? { color: s.iconColor ?? "var(--text-secondary)" }
                : undefined
            }
          >
            {s.icon ? (
              <NodeIcon name={s.icon} size={28} />
            ) : (
              <span className={styles.iconPlaceholder} />
            )}
          </button>
        }
      >
        <IconPickerPanel
          nodeStyle={s}
          onSelectIcon={(name) => {
            onUpdateStyle(node.id, { icon: name })
          }}
          onRemoveIcon={() => {
            onUpdateStyle(node.id, { icon: undefined, iconColor: undefined })
            setPickerOpen(false)
          }}
          onSelectColor={(color) => {
            onUpdateStyle(node.id, { iconColor: color })
          }}
        />
      </Popover>

      {focused ? (
        <input
          className={styles.titleInput}
          style={titleStyle}
          ref={inputRef}
          value={node.title}
          onChange={(e) => onUpdateTitle(node.id, e.target.value)}
          onSelect={recordSelection}
          onMouseDown={recordSelection}
          onKeyUp={recordSelection}
          onBlur={() => setFocused(false)}
          placeholder={t`Untitled`}
        />
      ) : node.title === "" ? (
        <span
          className={styles.titleText}
          style={titleStyle}
          tabIndex={0}
          onMouseDown={handleTitleMouseDown}
          onFocus={() => setFocused(true)}
        >
          <span className={styles.placeholder}>{t`Untitled`}</span>
        </span>
      ) : (
        <TitleSegments
          title={node.title}
          // Marks are a second layer over the same title, so "sync title
          // style" has to switch them off too or the setting stops meaning
          // what it says.
          marks={syncStyle ? node.titleMarks : undefined}
          strikethrough={syncStyle && s.strikethrough}
          className={styles.titleText}
          tabIndex={0}
          style={titleStyle}
          onMouseDown={handleTitleMouseDown}
          onFocus={() => setFocused(true)}
        />
      )}
    </div>
  )
}
