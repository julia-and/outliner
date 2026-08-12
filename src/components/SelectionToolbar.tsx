// The floating toolbar over a live text selection in a title.
//
// It is NOT one toolbar. Every `TitleEditor` mount renders its own, and
// `view.hasFocus()` arbitrates — the browser guarantees a single
// `activeElement`, so at most one is ever visible. That is what lets the note
// header have one too: `titleViewRegistry` holds a single `nodeId`-keyed slot
// that only the active row may claim, and the header renders the *same* node
// (App.tsx -> EditorView.tsx), so a second claimant there would satisfy
// OutlineRow's `!getTitleView(node.id)` destroy-check forever and strand the
// outline in insert mode with no editor. This component never touches the
// registry: it holds the `EditorView` directly.
//
// It also means the virtualizer needs no handling at all. The row unmounts, the
// TitleEditor unmounts, this unmounts — same commit, no teardown code.
//
// Range-only. Nothing here writes a `NodeStyle`; the row/children layer stays
// with the right-click FormatPanel.

import { useEffect, useLayoutEffect, useMemo, useState } from "react"
import type { MouseEvent } from "react"
import type * as Y from "yjs"
import { t } from "@lingui/core/macro"
import { Trans } from "@lingui/react/macro"
import classNames from "classnames"
import {
  autoUpdate,
  flip,
  FloatingPortal,
  offset,
  shift,
  useFloating,
  type VirtualElement,
} from "@floating-ui/react"
import { posToDOMRect } from "@milkdown/prose"
import type { Command } from "@milkdown/prose/state"
import type { EditorView } from "@milkdown/prose/view"
import {
  Bold,
  Check,
  Code,
  Eraser,
  Italic,
  Paintbrush,
  Strikethrough,
} from "lucide-react"
import {
  attributesOfMarks,
  clearTitleMarksInSelection,
  runTitleCommand,
  setTitleValueMarks,
  titleMarksAt,
  toggleTitleMark,
  type TitleToggleKey,
} from "../titleCommands"
import type { MarkAttributes } from "../types"
import { isNative } from "../native"
import { colorLabel, COLOR_PALETTE, PRESETS } from "../utils/palette"
import { Popover } from "./Popover"
import styles from "./SelectionToolbar.module.css"

// Keeps the click from moving focus out of the title editor. Without it the
// contenteditable blurs, ProseMirror dispatches a selection transaction, and
// the range this toolbar exists to format is gone before the command runs.
//
// On the two container elements rather than on ~35 buttons: the default action
// (moving focus) runs after dispatch completes, so cancelling anywhere along
// the bubble path is enough. FormatPanel has to do it per-button only because
// its container also holds a <select>, whose opening mousedown must survive.
const keepFocus = (e: MouseEvent) => e.preventDefault()

const TOGGLES: {
  key: TitleToggleKey
  Icon: typeof Bold
  label: () => string
}[] = [
  { key: "bold", Icon: Bold, label: () => t`Bold` },
  { key: "italic", Icon: Italic, label: () => t`Italic` },
  { key: "strikethrough", Icon: Strikethrough, label: () => t`Strikethrough` },
  { key: "code", Icon: Code, label: () => t`Inline code` },
]

/**
 * Where the pill points.
 *
 * ProseMirror's coords, not `window.getSelection()`'s: two title views bind the
 * same fragment and a document has exactly one DOM selection, so a Range rect
 * cannot say which view owns it. It is also the same `state.selection` the
 * commands write to. `posToDOMRect` biases the end with `coordsAtPos(to, -1)`,
 * which is the fix for the 0x0 rect a boundary Range reports.
 *
 * The destroyed/disconnected guard is not paranoia: `autoUpdate`'s scroll
 * handler runs `computePosition` asynchronously, so a row scrolled out of the
 * virtualizer mid-flight would ask a view whose `docView` is already null.
 *
 * The clamp is this app's. `.pmTitle` is `overflow-x: auto` inside a 32px row,
 * so a selection scrolled past the right edge has real coords outside the box.
 */
function selectionRect(view: EditorView): DOMRect {
  if (view.isDestroyed || !view.dom.isConnected) return new DOMRect()
  const { from, to } = view.state.selection
  const sel = posToDOMRect(view, from, to)
  const box = view.dom.getBoundingClientRect()
  const left = Math.max(sel.left, box.left)
  const right = Math.min(sel.right, box.right)
  return right > left
    ? new DOMRect(left, sel.top, right - left, sel.height)
    : new DOMRect(box.left, sel.top, 0, sel.height)
}

interface ColorCardProps {
  active: MarkAttributes
  onColor: (color: string | undefined) => void
  onBackground: (color: string | undefined) => void
  onPreset: (preset: { color: string; backgroundColor: string }) => void
}

const ColorCard = ({
  active,
  onColor,
  onBackground,
  onPreset,
}: ColorCardProps) => {
  const swatches = (
    current: string | undefined,
    set: (color: string | undefined) => void,
    name: (color: string) => string,
  ) => (
    <div className={styles.swatches}>
      {COLOR_PALETTE.map((color) => (
        <button
          key={color}
          className={styles.swatch}
          style={{ background: color }}
          // Re-clicking the active swatch clears it, as in FormatPanel. There
          // is deliberately no separate "none" chip: COLOR_PALETTE is the
          // swatch list and its comment says it must not grow.
          onClick={() => set(current === color ? undefined : color)}
          aria-pressed={current === color}
          aria-label={name(color)}
          title={colorLabel(color)}
        >
          {current === color && <Check className={styles.check} size={14} />}
        </button>
      ))}
    </div>
  )

  return (
    <div className={styles.card} onMouseDown={keepFocus}>
      <div className={styles.section}>
        <div className={styles.label}>
          <Trans>Text color</Trans>
        </div>
        {swatches(
          active.color,
          onColor,
          (color) => t`Text color: ${colorLabel(color)}`,
        )}
      </div>

      <div className={styles.section}>
        <div className={styles.label}>
          <Trans>Background color</Trans>
        </div>
        {swatches(
          active.backgroundColor,
          onBackground,
          (color) => t`Background color: ${colorLabel(color)}`,
        )}
      </div>

      <div className={styles.section}>
        <div className={styles.label}>
          <Trans>Presets</Trans>
        </div>
        <div className={styles.presets}>
          {PRESETS.map((preset) => (
            <button
              key={preset.label}
              className={styles.preset}
              style={{
                color: preset.color,
                backgroundColor: preset.backgroundColor,
              }}
              onClick={() => onPreset(preset)}
              aria-label={preset.label}
              title={preset.label}
            >
              {preset.short}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

interface PillProps {
  view: EditorView
  rowStyleOn?: (key: TitleToggleKey) => boolean
  undoManager?: Y.UndoManager
}

/**
 * The toolbar itself, mounted only while it should be on screen.
 *
 * Every early return lives in `TitleSelectionToolbar` above and none here, and
 * that split is mandatory rather than tidy: returning before these hooks is a
 * Rules-of-Hooks violation the first time a selection collapses. Mounting and
 * unmounting also resets `useFloating`'s `isPositioned` (it only clears when
 * `open` goes false) so the pill never paints a frame at the previous
 * selection's coordinates, and it drops `brushOpen` so the colour card cannot
 * reappear anchored to text the user has since moved away from.
 */
const Pill = ({ view, rowStyleOn, undoManager }: PillProps) => {
  const [brushOpen, setBrushOpen] = useState(false)

  // One object for the life of the view, reading the coords INSIDE the
  // callback. Memoizing on the selection instead re-runs floating-ui's
  // `setPositionReference` effect on every keystroke — the "Maximum update
  // depth exceeded" documented on OutlineView's contextMenuVirtualRef.
  const anchor = useMemo<VirtualElement>(
    () => ({
      getBoundingClientRect: () => selectionRect(view),
      // Mandatory: autoUpdate derives its scroll ancestors from the reference,
      // and a bare VirtualElement has none — without this the pill ignores the
      // outline container's scrolling entirely.
      contextElement: view.dom,
    }),
    [view],
  )

  const { refs, floatingStyles, update, isPositioned } = useFloating({
    placement: "top",
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(8),
      // Plain flip: it has to measure the *floating* element against the
      // viewport, which is what the default does. `altBoundary` swaps that for
      // the reference, and the pill then flipped below a selection it had ample
      // room above — measured, not theoretical.
      flip({ padding: 8 }),
      shift({ padding: 8 }),
    ],
  })

  useEffect(() => {
    refs.setPositionReference(anchor)
  }, [anchor, refs])

  // floating-ui does not re-measure on re-render: `update` is memoized on
  // [middleware, placement, strategy] with the middleware deep-equal guarded,
  // and `autoUpdate` only observes the reference *resizing* — `view.dom` never
  // does when the selection moves inside it. Without this, Shift+End leaves the
  // pill on the old range. Terminates because `update` only calls `setData`
  // when the computed position actually differs.
  useLayoutEffect(update)

  const run = (command: Command) => {
    // Its own undo step, as the panel's actions are. A no-op in the note
    // header, which is passed no undo manager — same as its Cmd+B already.
    undoManager?.stopCapturing()
    // Straight through: NOT overWholeTitle (there is always a range here, so it
    // would be a no-op anyway) and NOT OutlineView's dispatchTitle, which is
    // reachable only from the row that opened the context menu.
    runTitleCommand(view, command)
    // No manual re-render: applyMarkChange dispatches, and TitleEditor's
    // dispatchTransaction is what tells React the state moved.
  }

  // Booleans layer the row style, so Bold reads "on" for an unmarked word in a
  // bold row — matching what toggleTitleMark will actually decide. Colours read
  // the marks alone: layering would put a checkmark on the row's colour, and
  // clicking it would remove a mark that is not there and dispatch nothing.
  const marks = attributesOfMarks(titleMarksAt(view.state))
  const rowOn = (key: TitleToggleKey) => rowStyleOn?.(key) === true
  const on = (key: TitleToggleKey) =>
    marks[key] === undefined ? rowOn(key) : marks[key] === true

  return (
    <FloatingPortal>
      <div
        ref={refs.setFloating}
        className={styles.pill}
        style={{ ...floatingStyles, opacity: isPositioned ? 1 : 0 }}
        role="toolbar"
        aria-label={t`Format selection`}
        tabIndex={-1}
        onMouseDown={keepFocus}
        // React portals bubble through the REACT tree, and this is a descendant
        // of OutlineRow's row div, which carries onClick / onDoubleClick /
        // onContextMenu. Without these, right-clicking the pill opens the
        // FormatPanel and double-clicking Bold enters insert mode on the row.
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
      >
        {TOGGLES.map(({ key, Icon, label }) => (
          <button
            key={key}
            className={classNames(styles.btn, on(key) && styles.active)}
            onClick={() => run(toggleTitleMark(key, rowOn(key)))}
            aria-pressed={on(key)}
            aria-label={label()}
            title={label()}
          >
            <Icon size={16} />
          </button>
        ))}

        <Popover
          open={brushOpen}
          onOpenChange={setBrushOpen}
          placement="bottom-end"
          offset={8}
          trigger={
            <button
              className={classNames(styles.btn, brushOpen && styles.active)}
              aria-pressed={brushOpen}
              aria-label={t`Colors`}
              title={t`Colors`}
            >
              <Paintbrush size={16} />
            </button>
          }
        >
          <ColorCard
            active={marks}
            onColor={(color) => run(setTitleValueMarks({ color }))}
            onBackground={(backgroundColor) =>
              run(setTitleValueMarks({ backgroundColor }))
            }
            onPreset={(preset) =>
              // One command, so the pair is one transaction and one undo step.
              run(
                setTitleValueMarks({
                  color: preset.color,
                  backgroundColor: preset.backgroundColor,
                }),
              )
            }
          />
        </Popover>

        <button
          className={styles.btn}
          onClick={() => run(clearTitleMarksInSelection())}
          aria-label={t`Clear formatting`}
          title={t`Clear formatting`}
        >
          <Eraser size={16} />
        </button>
      </div>
    </FloatingPortal>
  )
}

export interface TitleSelectionToolbarProps {
  /** The live view, or null before mount and after teardown. */
  view: EditorView | null
  /** The row's context menu is open — one formatting surface at a time. */
  suppressed?: boolean
  /** What the row's NodeStyle says about a toggle. */
  rowStyleOn?: (key: TitleToggleKey) => boolean
  undoManager?: Y.UndoManager
}

export const TitleSelectionToolbar = ({
  view,
  suppressed,
  rowStyleOn,
  undoManager,
}: TitleSelectionToolbarProps) => {
  // Gate on pointerup. This pill sits 8px above a 32px row and would otherwise
  // chase the cursor across the row above for the whole of a drag-select.
  // Keyboard selection is untouched: nothing arms this but a pointerdown inside
  // the editor. Cleared on blur and pointercancel too — a pointerup released
  // outside the window never arrives, and a latched flag would suppress the
  // pill until the next complete click.
  const [dragging, setDragging] = useState(false)
  useEffect(() => {
    if (!view) return
    const dom = view.dom
    const start = () => setDragging(true)
    const stop = () => setDragging(false)
    dom.addEventListener("pointerdown", start)
    window.addEventListener("pointerup", stop, true)
    window.addEventListener("pointercancel", stop, true)
    window.addEventListener("blur", stop)
    return () => {
      dom.removeEventListener("pointerdown", start)
      window.removeEventListener("pointerup", stop, true)
      window.removeEventListener("pointercancel", stop, true)
      window.removeEventListener("blur", stop)
    }
  }, [view])

  // `isNative()` belongs on this line and nowhere else. Every hook is above it,
  // so no Rules-of-Hooks violation and no prop to thread through `TitleEditor`
  // and its two call sites — and `Pill` cannot host it, for the reason its own
  // doc comment gives (:203-213).
  //
  // On iOS the selection callout is the formatting surface. It anchors to the
  // same selection rectangle this pill does and it now carries the same verbs
  // (src/titleFormatOwner.ts), so leaving both up would mean two overlapping
  // toolbars over one range — the thing this whole change exists to remove.
  //
  // Not the `dragging` gate's job either, and not reusable as one: that gate
  // holds until `pointerup` (:373-379), which is when the callout arrives.
  //
  // The consequence, named rather than discovered later: a bundle running
  // against a native binary that predates the edit-menu work loses the pill and
  // gets nothing back — `window.ol.native` says "native shell", not "this shell
  // builds a format menu". The fix if that ever bites in practice is the
  // capability handshake in ios/DESIGN-native-edit-menu.md §9, not a second
  // gate here.
  if (!view || view.isDestroyed || suppressed || dragging || isNative())
    return null
  const { empty, from, to } = view.state.selection
  if (empty || view.state.doc.textBetween(from, to) === "") return null
  // The single activeElement is what makes the row's toolbar and the note
  // header's mutually exclusive. It also excludes nav mode as a consequence —
  // a read-only title cannot hold focus — so there is no separate gate for it.
  if (!view.hasFocus()) return null

  return <Pill view={view} rowStyleOn={rowStyleOn} undoManager={undoManager} />
}
