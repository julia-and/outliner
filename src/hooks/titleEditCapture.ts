// DOM-side half of the title selection mechanism (titleSelection.ts holds the
// state). Both title inputs — the outline row and the note header — need the
// identical pair of behaviours, so they live here rather than in either
// component: importing non-component values out of a component module breaks
// react-refresh, and neither owner could create a shared module.
//
//   captureTitleSelection — records what is selected right now.
//   useTitleEditCapture   — records what is about to be replaced.

import { useEffect } from "react"
import type { EditRange } from "../titleMarks"
import {
  clearPendingTitleEdit,
  setPendingTitleEdit,
  setTitleSelection,
} from "../titleSelection"

/**
 * Records the input's current selection so the format actions can read it
 * later. Right-click collapses the DOM selection before `contextmenu` fires,
 * so anything that snapshots at popover-open time sees an empty range; this
 * runs while the user still has one.
 */
export function captureTitleSelection(
  input: HTMLInputElement | null,
  nodeId: string,
): void {
  if (!input) return
  const start = input.selectionStart
  const end = input.selectionEnd
  if (start === null || end === null) return
  setTitleSelection(
    {
      nodeId,
      from: Math.min(start, end),
      to: Math.max(start, end),
      // The live DOM value, not the record: the guard in titleSelection.ts
      // compares this against the stored title to reject a stale range.
      title: input.value,
    },
    // The range lives exactly as long as this element does.
    input,
  )
}

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff
const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff

/**
 * The range this `beforeinput` is about to replace. `getTargetRanges()` is
 * specified to return nothing for <input>, so the selection is the only
 * source. Returns null when the removed range cannot be known exactly —
 * updateTitle then falls back to its prefix/suffix diff, which is worse but
 * never wrong about the text itself.
 */
function describeEdit(
  event: InputEvent,
  input: HTMLInputElement,
): EditRange | null {
  const start = input.selectionStart
  const end = input.selectionEnd
  if (start === null || end === null) return null

  let from = Math.min(start, end)
  let to = Math.max(start, end)
  const value = input.value

  if (from === to) {
    // A collapsed caret plus a delete removes the neighbouring unit. Word and
    // line deletes vary by platform and are not worth guessing at.
    if (event.inputType === "deleteContentBackward") {
      if (from === 0) return null
      from -= isLowSurrogate(value.charCodeAt(from - 1)) && from >= 2 ? 2 : 1
    } else if (event.inputType === "deleteContentForward") {
      if (to === value.length) return null
      to +=
        isHighSurrogate(value.charCodeAt(to)) && to + 2 <= value.length ? 2 : 1
    } else if (event.inputType.startsWith("delete")) {
      return null
    }
  }

  const inserted = event.data ?? event.dataTransfer?.getData("text/plain") ?? ""
  return { from, to, insertedLength: inserted.length }
}

/**
 * Subscribes to the native `beforeinput`. React's `onBeforeInput` is
 * synthesised from `textInput`, so it carries no `inputType` and never fires
 * for a deletion — useless for building an EditRange.
 */
export function useTitleEditCapture(
  inputRef: React.RefObject<HTMLInputElement | null>,
  nodeId: string,
  enabled: boolean,
): void {
  useEffect(() => {
    if (!enabled) return
    const input = inputRef.current
    if (!input) return
    const onBeforeInput = (event: Event) => {
      const edit = describeEdit(event as InputEvent, input)
      if (edit) setPendingTitleEdit(nodeId, edit)
      else clearPendingTitleEdit()
    }
    input.addEventListener("beforeinput", onBeforeInput)
    return () => input.removeEventListener("beforeinput", onBeforeInput)
  }, [inputRef, nodeId, enabled])
}
