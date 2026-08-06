// Outline-level keyboard dispatch.
//
// In insert mode the active row is a live ProseMirror over the title's
// Y.XmlFragment, and PM's own keymap gets the keystroke first. PM calls
// `preventDefault` but never `stopPropagation`, and this dispatch is reached
// from a React handler on an ancestor container, so the container's onKeyDown
// must bail on `e.defaultPrevented` — otherwise every chord PM owns fires
// twice. The chords PM owns while a view is mounted are Enter, Escape, Tab,
// Shift-Tab, the arrows at a text boundary, Mod-b/i/Shift-s/e, Mod-z /
// Mod-Shift-z / Mod-y, Mod-u, and the date/time chords.
//
// The INSERT_HANDLERS entries for those chords are therefore *fallbacks*, for
// the window where no view is mounted (the virtualizer can scroll the active
// row out, §9.2 of the plan). They still claim the chord so it cannot fall
// through to the browser.
import * as Y from "yjs"
import {
  addSibling,
  addRootSibling,
  addChild,
  toggleCollapse,
  deleteNode,
  moveNode,
  indentNode,
  outdentNode,
  updateStyle,
} from "../store"
import { getBindings, matchesBinding, KeyBinding } from "../utils/shortcuts"
import { NodeRecord, OutletNode } from "../types"
import {
  buildClipboardPayload,
  payloadToHtml,
  payloadToPlainText,
} from "../utils/clipboard"

export interface OutlineKeyContext {
  e: React.KeyboardEvent | KeyboardEvent
  doc: Y.Doc
  nodes: OutletNode[]
  /** The materialised snapshot, not the Y map: titles live in a sibling map. */
  nodeMap: Map<string, NodeRecord>
  activeId: string | null
  idx: number // index of active node in nodes[], or -1
  setActive: (id: string) => void
  /**
   * `forId` is accepted and ignored. It used to say which row to snapshot
   * the pre-edit title of, and Escape no longer restores anything, but
   * OutlineView still passes it.
   */
  setMode: (m: "nav" | "insert", forId?: string) => void
  undo: () => void
  redo: () => void
  focusEditor?: () => void
  getTemplateContent?: (id: string) => string | undefined
  // Closes the undo manager's current capture group. The UndoManager merges
  // by elapsed time only (captureTimeout 500), so without this a format lands
  // in the same undo step as whatever the user typed a moment earlier.
  stopCapturing?: () => void
}

type Handler = (ctx: OutlineKeyContext) => void

// Find the next node selection after deleting/cutting nodes[idx]:
// previous sibling first, else the next visible sibling at the same depth
// or shallower (siblings or ancestors-of-following nodes).
function nextSelectionAfterRemoval(
  nodes: OutletNode[],
  idx: number,
): string | null {
  if (idx <= 0) {
    const nodeToDelete = nodes[idx]
    if (!nodeToDelete) return null
    const found = nodes
      .slice(idx + 1)
      .find((n) => n.depth <= nodeToDelete.depth)
    return found ? found.id : null
  }
  const prev = nodes[idx - 1]
  return prev ? prev.id : null
}

function copyCurrentSubtreeToClipboard(ctx: OutlineKeyContext): void {
  if (!ctx.activeId) return
  const payload = buildClipboardPayload(ctx.activeId, ctx.nodeMap)
  navigator.clipboard
    .write([
      new ClipboardItem({
        "text/html": new Blob([payloadToHtml(payload)], { type: "text/html" }),
        "text/plain": new Blob([payloadToPlainText(payload)], {
          type: "text/plain",
        }),
      }),
    ])
    .catch(() => {
      const ta = document.createElement("textarea")
      ta.value = payloadToPlainText(payload)
      document.body.appendChild(ta)
      ta.select()
      document.execCommand("copy")
      document.body.removeChild(ta)
    })
}

// Keys a format shortcut can toggle. Only `code` has no row-level equivalent.
type FormatKey = "bold" | "italic" | "strikethrough" | "code"
type RowStyleKey = "bold" | "italic" | "strikethrough"

function isRowStyleKey(key: FormatKey): key is RowStyleKey {
  return key !== "code"
}

/**
 * Row-level formatting: toggle the whole row's NodeStyle.
 *
 * The range half of this used to live here, reading a module-level selection
 * ref captured off an <input>. It is gone. A mounted title view has a real
 * selection *and* `storedMarks`, so `toggleTitleMark` in the view's keymap
 * owns Mod-b/i/Shift-s/e whenever a view exists, and this never sees those
 * chords (PM has already set `defaultPrevented`).
 *
 * What is left is the nav-mode meaning, plus the fallback for insert mode with
 * no view mounted — where there is no caret to hang a mark on, so the row
 * style is the only thing left to toggle.
 */
function toggleFormat(ctx: OutlineKeyContext, key: FormatKey): void {
  if (!ctx.activeId) return
  // `code` exists only as a range mark — NodeStyle has no such field — so
  // without a view there is nothing it could toggle.
  if (!isRowStyleKey(key)) return
  const record = ctx.nodeMap.get(ctx.activeId)
  if (!record) return
  updateStyle(ctx.doc, ctx.activeId, { [key]: record.style?.[key] !== true })
}

// --- Handler maps ---

// Registered in BOTH maps. dispatchOutlineKey returns after INSERT_HANDLERS
// when the mode is insert, so a nav-only registration could never fire while
// the user was typing.
const FORMAT_HANDLERS: Record<string, Handler> = {
  "format.bold": (ctx) => toggleFormat(ctx, "bold"),
  "format.italic": (ctx) => toggleFormat(ctx, "italic"),
  "format.strikethrough": (ctx) => toggleFormat(ctx, "strikethrough"),
  "format.code": (ctx) => toggleFormat(ctx, "code"),
}

const NAV_HANDLERS: Record<string, Handler> = {
  "nav.up": ({ idx, nodes, setActive }) => {
    const prev = nodes[idx - 1]
    if (prev) setActive(prev.id)
  },
  "nav.down": ({ idx, nodes, setActive }) => {
    const next = nodes[idx + 1]
    if (next) setActive(next.id)
  },
  "nav.expand": ({ idx, nodes, doc }) => {
    const node = nodes[idx]
    if (node?.hasChildren && node.collapsed) toggleCollapse(doc, node.id)
  },
  "nav.collapse": ({ idx, nodes, doc, setActive }) => {
    const node = nodes[idx]
    if (!node) return
    if (node.hasChildren && !node.collapsed) {
      toggleCollapse(doc, node.id)
      return
    }
    // Already collapsed (or no children): jump to parent.
    for (let i = idx - 1; i >= 0; i--) {
      const candidate = nodes[i]
      if (candidate && candidate.depth < node.depth) {
        setActive(candidate.id)
        return
      }
    }
  },
  "nav.focus-editor": ({ focusEditor }) => focusEditor?.(),

  "node.move-up": ({ activeId, doc }) => {
    if (activeId) moveNode(doc, activeId, "up")
  },
  "node.move-down": ({ activeId, doc }) => {
    if (activeId) moveNode(doc, activeId, "down")
  },
  "node.indent": ({ activeId, doc }) => {
    if (activeId) indentNode(doc, activeId)
  },
  "node.outdent": ({ activeId, doc }) => {
    if (activeId) outdentNode(doc, activeId)
  },
  "node.add-sibling": ({ activeId, doc, setActive, setMode }) => {
    if (!activeId) return
    const newId = addSibling(doc, activeId)
    setActive(newId)
    setMode("insert")
  },
  "node.add-child": ({
    activeId,
    doc,
    nodeMap,
    getTemplateContent,
    setActive,
    setMode,
  }) => {
    if (!activeId) return
    const parent = nodeMap.get(activeId)
    const templateId = parent?.data?.defaultChildTemplateId as
      string | undefined
    const templateContent = templateId
      ? getTemplateContent?.(templateId)
      : undefined
    const newId = addChild(doc, activeId, templateContent)
    setActive(newId)
    setMode("insert")
  },
  "node.add-root": ({ activeId, doc, setActive, setMode }) => {
    if (!activeId) return
    const newId = addRootSibling(doc, activeId)
    setActive(newId)
    setMode("insert")
  },

  "node.edit": ({ setMode }) => setMode("insert"),
  "node.delete": (ctx) => {
    if (!ctx.activeId) return
    const nextId = nextSelectionAfterRemoval(ctx.nodes, ctx.idx)
    const idToDelete = ctx.activeId
    if (nextId) ctx.setActive(nextId)
    deleteNode(ctx.doc, idToDelete)
  },
  "node.copy": (ctx) => copyCurrentSubtreeToClipboard(ctx),
  "node.cut": (ctx) => {
    copyCurrentSubtreeToClipboard(ctx)
    if (!ctx.activeId) return
    const nextId = nextSelectionAfterRemoval(ctx.nodes, ctx.idx)
    const idToDelete = ctx.activeId
    if (nextId) ctx.setActive(nextId)
    deleteNode(ctx.doc, idToDelete)
  },
  // Paste is handled by the document-level paste event, not keydown — but
  // the shortcut still needs to be a no-op so the cascade doesn't fall
  // through to a different handler.
  "node.paste": () => {},

  "node.undo": ({ undo }) => undo(),
  "node.redo": ({ redo }) => redo(),

  ...FORMAT_HANDLERS,
}

const INSERT_HANDLERS: Record<string, Handler> = {
  "insert.confirm": ({ setMode }) => setMode("nav"),
  // Escape leaves insert mode. It does NOT restore the pre-edit title any
  // more, and there is no snapshot to restore from: the title is a shared
  // Y.XmlFragment, so every keystroke is already committed and synced.
  // "Restore" would be a new forward edit that deletes and re-inserts the
  // whole title, clobbering whatever a second device typed into it while this
  // one was editing — the exact convergence property the fragment buys. It
  // would also land on the undo stack as one more thing to undo. Cmd+Z is the
  // affordance, and it works in insert mode now (below).
  "insert.cancel": ({ setMode }) => setMode("nav"),
  // Owned by the title view's keymap, which inserts at the caret through a PM
  // transaction. Claimed here so that with no view mounted the chord is still
  // swallowed rather than handed to the browser — the old body read
  // `document.activeElement.value`, which is `undefined` on a contentEditable,
  // so these were silent no-ops the moment the <input> went away.
  "insert.date": () => {},
  "insert.time": () => {},
  "insert.datetime": () => {},
  // Cmd+Z was registered in NAV_HANDLERS only, so it was dead in insert mode:
  // the browser's own contentEditable undo ran instead and mutated the DOM out
  // of band, which desyncs ProseMirror from the Y.Doc. The view's keymap
  // claims Mod-z first; this is the no-view fallback, and it reaches the same
  // doc-scoped UndoManager either way.
  "node.undo": ({ undo }) => undo(),
  "node.redo": ({ redo }) => redo(),
  ...FORMAT_HANDLERS,
}

function tryDispatch(
  ctx: OutlineKeyContext,
  handlers: Record<string, Handler>,
  bindings: Record<string, KeyBinding>,
): boolean {
  for (const id in handlers) {
    const binding = bindings[id]
    const handler = handlers[id]
    if (!binding || !handler) continue
    if (matchesBinding(ctx.e, binding)) {
      ctx.e.preventDefault()
      handler(ctx)
      return true
    }
  }
  return false
}

// Hardcoded alias: Tab indents, Shift+Tab outdents in nav mode. Kept out of
// the binding map because it isn't user-remappable.
//
// Nav mode only, deliberately. Insert-mode Tab has to be claimed by the title
// view's keymap: hoisting this alias into INSERT_HANDLERS would still let the
// browser move DOM focus out of the contentEditable first on the frame where
// no view is mounted, and PM is the only thing that can preventDefault early
// enough to stop it.
function tryTabAlias(ctx: OutlineKeyContext): boolean {
  if (ctx.e.key !== "Tab") return false
  ctx.e.preventDefault()
  if (!ctx.activeId) return true
  if (ctx.e.shiftKey) outdentNode(ctx.doc, ctx.activeId)
  else indentNode(ctx.doc, ctx.activeId)
  return true
}

export function dispatchOutlineKey(
  ctx: OutlineKeyContext,
  mode: "nav" | "insert",
): void {
  const bindings = getBindings()
  if (mode === "insert") {
    tryDispatch(ctx, INSERT_HANDLERS, bindings)
    return
  }
  if (tryTabAlias(ctx)) return
  tryDispatch(ctx, NAV_HANDLERS, bindings)
}
