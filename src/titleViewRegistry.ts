// Where the FormatPanel finds the title editor it is supposed to act on.
//
// The panel lives in a floating portal, outside the row and outside the
// ProseMirror view, so it cannot hold a ref to it. It used to work around that
// by freezing a character range at open time and re-applying it to the record's
// title string — which silently fell through to whole-row formatting the moment
// the frozen range went stale. There is no range to freeze any more: the view
// is mounted on the active row and its `EditorState.selection` is the live
// truth, so the panel only needs a way to reach it.
//
// Exactly one entry at a time, and only the active row's editor may claim it
// (`registerAsActive` on TitleEditor). The note header binds the same fragment
// and deliberately does not register: two claimants would leave the panel
// acting on whichever mounted last.

import type { EditorView } from "@milkdown/prose/view"

let current: { nodeId: string; view: EditorView } | null = null
let version = 0
const listeners = new Set<() => void>()

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

/** Call from the title editor's mount effect, after the view is constructed. */
export function registerTitleView(nodeId: string, view: EditorView): void {
  if (current?.view === view && current.nodeId === nodeId) return
  current = { nodeId, view }
  emit()
}

/**
 * Call from the same effect's cleanup. Passing the view rather than the id
 * makes a late cleanup harmless: a remount that already registered the new view
 * is not unregistered by the old one's teardown.
 */
export function unregisterTitleView(view: EditorView): void {
  if (current?.view !== view) return
  current = null
  emit()
}

/**
 * The live view for `nodeId`, or null.
 *
 * Null for a destroyed view as well: `EditorView.destroy()` drops `docView`,
 * and dispatching a transaction into a view in that state throws. A format
 * action arriving after the virtualizer unmounted the row must be a no-op, not
 * a crash.
 */
export function getTitleView(
  nodeId: string | null | undefined,
): EditorView | null {
  if (!nodeId || current?.nodeId !== nodeId) return null
  return current.view.isDestroyed ? null : current.view
}

/**
 * Announce that the registered view's state changed in a way the panel should
 * re-read — a new selection, or new `storedMarks`.
 *
 * Nothing else notices: the panel is a React tree with no subscription to the
 * view, and a `storedMarks` change writes nothing to the Y.Doc, so the outline
 * snapshot does not move either.
 */
export function notifyTitleViewChanged(): void {
  emit()
}

export function subscribeTitleView(callback: () => void): () => void {
  listeners.add(callback)
  return () => {
    listeners.delete(callback)
  }
}

/** `useSyncExternalStore` snapshot: a counter, because a view is mutable. */
export function titleViewVersion(): number {
  return version
}
