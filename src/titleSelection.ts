// Live title selection, held module-level so no prop threading is needed.
//
// Same shape of mechanism as `pendingNodeContent` in nodeOps.ts: one piece of
// mutable state next to exported accessors, imported directly by whoever needs
// it. Two jobs:
//
//   1. What is selected right now. Right-click collapses the DOM selection
//      before `contextmenu` fires, so by the time a format panel opens the
//      range is already gone — this ref recorded it while the user still had
//      it (written on select / mousedown / keyup in the title input).
//   2. What the user is about to replace, recorded on `beforeinput`. That
//      gives updateTitle an exact EditRange and keeps remapMarks off its
//      ambiguous diff fallback.
//
// Every read is guarded: a remote record can arrive between the selection and
// the click, and applying a mark to a stale range lands it on different words,
// in range, with no clamp and no warning. Hence the reader takes the node id
// and title it expects and returns null when either has moved on.

import type { EditRange } from "./titleMarks"

export interface TitleSelection {
  nodeId: string
  from: number
  to: number
  title: string
}

let selection: TitleSelection | null = null
// The input the range was taken from. A selection outlives the field it was
// made in only as an invisible range nobody can point at, so the element is
// the range's lifetime: once React has unmounted it, the range is dead.
let owner: HTMLInputElement | null = null

export function setTitleSelection(
  next: TitleSelection,
  input: HTMLInputElement,
): void {
  selection = next
  owner = input
}

export function clearTitleSelection(): void {
  selection = null
  owner = null
}

/**
 * The current selection, or null when it does not belong to `nodeId`, was
 * taken against a different `title` than the one now stored, or was made in
 * a field that is no longer on screen.
 */
export function getTitleSelection(
  nodeId: string,
  title: string,
): TitleSelection | null {
  if (!selection) return null
  // Leaving insert mode unmounts the input, and clearTitleSelection says so
  // explicitly — but a keyup still in flight can re-record the range after
  // that call, so ordering alone cannot be trusted. The element's own
  // liveness can: an unmounted input means the user can no longer see what
  // the range refers to, and formatting must fall back to the row.
  if (!owner || !owner.isConnected) return null
  if (selection.nodeId !== nodeId || selection.title !== title) return null
  return selection
}

/** Unguarded peek, for debugging and for callers that only need the node id. */
export function peekTitleSelection(): TitleSelection | null {
  return selection
}

// --- Pending edit (recorded on beforeinput, consumed by the input handler) ---

let pendingEdit: { nodeId: string; edit: EditRange } | null = null

export function setPendingTitleEdit(nodeId: string, edit: EditRange): void {
  pendingEdit = { nodeId, edit }
}

/** Reads and clears the pending edit; returns undefined for another node. */
export function consumePendingTitleEdit(nodeId: string): EditRange | undefined {
  const current = pendingEdit
  pendingEdit = null
  if (!current || current.nodeId !== nodeId) return undefined
  return current.edit
}

export function clearPendingTitleEdit(): void {
  pendingEdit = null
}
