// The one live ProseMirror view over an outline title.
//
// A title is a `Y.XmlFragment` (titleFragment.ts). Inactive rows render it
// statically from `toSegments` — 2000 of those cost ~1ms — so exactly one view
// exists at a time: the active row's. It stays mounted in nav mode too, with
// `editable: false`, because the format panel needs a live selection to act on
// and because a remount would cost the caret.
//
// Three properties here are the reason this component exists at all, and each
// one is easy to break:
//
//  1. `storedMarks`. Cmd+B at a collapsed caret followed by typing must come
//     out bold. That is a ProseMirror-only affordance — an <input> has nowhere
//     to hang it — and it is why `toggleTitleMark` sets `tr.setStoredMarks`
//     instead of applying a step when the selection is empty.
//  2. Row height parity with the static branch. The virtualizer pins
//     `estimateSize: () => 32` and never measures, so a view that renders one
//     pixel taller overlaps its neighbours and makes the drop-target geometry
//     drift. See the .pmTitle block in OutlineRow.module.css.
//  3. No double-fire. ProseMirror's keydown handler calls `preventDefault` but
//     never `stopPropagation`, and `dispatchOutlineKey` is a React handler on
//     an ancestor — so every chord this file claims must be ignored up there
//     via `if (e.defaultPrevented) return`.
//
//     There is NO "falls through to INSERT_HANDLERS" corollary, and believing
//     there was cost Cmd+Z entirely: prosemirror-view's `captureKeyDown`
//     returns true for Mod-B/I/Y/Z on its own and the caller then calls
//     `preventDefault`, so an unclaimed Cmd+Z is a swallowed Cmd+Z. Anything
//     this view should answer while editable has to be claimed here — undo,
//     redo, Home and End included. (In nav mode ProseMirror runs no edit
//     handler at all, so the container keeps every chord.)

import React, { useEffect, useReducer, useRef, useState } from "react"
import type * as Y from "yjs"
import {
  EditorState,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Command,
} from "@milkdown/prose/state"
import { Decoration, DecorationSet, EditorView } from "@milkdown/prose/view"
import { InputRule, inputRules } from "@milkdown/prose/inputrules"
import {
  getRelativeSelection,
  initProseMirrorDoc,
  ySyncPlugin,
  ySyncPluginKey,
  type ProsemirrorBinding,
} from "y-prosemirror"
import { titleSchema } from "../titleSchema"
import { flattenSliceToInline } from "../titlePaste"
import { getTitlesMap, sanitizeTitleFragmentOnce } from "../titleFragment"
import {
  runTitleCommand,
  toggleTitleMark,
  type TitleToggleKey,
} from "../titleCommands"
import {
  notifyTitleViewChanged,
  registerTitleView,
  unregisterTitleView,
} from "../titleViewRegistry"
import {
  claimFormatOwner,
  refreshFormatMenu,
  releaseFormatOwner,
} from "../formatIntent"
import { makeTitleFormatOwner } from "../titleFormatOwner"
import { touchNode } from "../nodeOps"
import { getBindings, IS_MAC, matchesBinding } from "../utils/shortcuts"
import { currentDateString, currentTimeString } from "../utils/dateTime"
import {
  activateTitleLink,
  findLinks,
  LINK_ATTR,
  LINK_CLASS,
} from "../utils/links"
import { formatBeforeInputProps } from "../editor/formatInputGuard"
import { TitleSelectionToolbar } from "./SelectionToolbar"

// --- Commands ---------------------------------------------------------------
//
// Formatting commands live in titleCommands.ts, because the FormatPanel needs
// the same ones and it must not reach into a component to get them. Only the
// date/time insertion is local: nothing outside the keymap ever wants it.

/** Replaces the selection with `text`. The date/time chords' one job. */
function insertTitleText(text: string): Command {
  return (state, dispatch) => {
    if (!dispatch) return true
    const { from, to } = state.selection
    dispatch(state.tr.insertText(text, from, to).scrollIntoView())
    return true
  }
}

// --- Plugins ----------------------------------------------------------------

/**
 * Typing the closing backtick of a `` `text` `` pair strips both backticks and
 * marks what was between them as code — the same trick the note editor's
 * highlight plugin uses for `==text==`. This replaces a hand-rolled diff over
 * the old string title, which needed three separate mark remaps to survive.
 */
function backtickCodeRule(): Plugin {
  return inputRules({
    rules: [
      new InputRule(/`([^`]+)`$/, (state, match, start, end) => {
        const code = state.schema.marks.code
        const inner = match[1]
        if (!code || !inner) return null
        return state.tr
          .replaceWith(start, end, state.schema.text(inner, [code.create()]))
          .removeStoredMark(code)
      }),
    ],
  })
}

/** Applies `flattenSliceToInline` to every paste and every text drop. */
function pasteFlattenPlugin(): Plugin {
  return new Plugin({
    props: {
      transformPasted: (slice) => flattenSliceToInline(slice),
    },
  })
}

/**
 * Emptying the title drops its stored marks.
 *
 * `TextSelection.replace` calls `tr.ensureMarks($from.marksAcross($to))` when
 * it deletes a selection (prosemirror-state), so wiping a title that was
 * uniformly `code` leaves `code` on the caret and the next character typed
 * comes back monospaced. That is the right call inside a document body, where
 * deleting a bold word and retyping it should stay bold. A title is one short
 * line, and select-all-then-delete reads as "reset this row".
 *
 * Only a transaction that *empties* a non-empty title clears them, so Cmd+B on
 * an already-empty title still applies to what gets typed next.
 */
function clearMarksOnEmptyPlugin(): Plugin {
  return new Plugin({
    appendTransaction(_transactions, oldState, newState) {
      if (newState.doc.textContent.length > 0) return null
      if (oldState.doc.textContent.length === 0) return null
      if (!newState.storedMarks?.length) return null
      return newState.tr.setStoredMarks([])
    },
  })
}

/**
 * Draws the link-looking runs of the title as anchors, and stores nothing.
 *
 * A decoration rather than a mark on purpose: a mark would have to be a schema
 * mark (titleSchema.ts states why the names are load-bearing), would land in the
 * Yjs delta, and would then have to be kept in step with the text every time the
 * user edits inside it. Recomputing on every state is ~one regex pass over one
 * short line, and it cannot go stale.
 */
function titleLinkPlugin(): Plugin {
  return new Plugin({
    props: {
      decorations(state) {
        const links = findLinks(state.doc.textContent)
        if (links.length === 0) return null
        // The single-block, inline-text-only schema is what makes this exact:
        // string index i is document position i + 1, with no node boundaries in
        // between to account for.
        return DecorationSet.create(
          state.doc,
          links.map((link) =>
            Decoration.inline(link.from + 1, link.to + 1, {
              nodeName: "a",
              href: link.href,
              title: link.href,
              class: LINK_CLASS,
              [LINK_ATTR]: "",
            }),
          ),
        )
      },
    },
  })
}

const placeholderPluginKey = new PluginKey("title-placeholder")

/** `content: attr(data-placeholder)` on the empty block. See the CSS. */
function placeholderPlugin(text: string): Plugin {
  return new Plugin({
    key: placeholderPluginKey,
    props: {
      decorations(state) {
        if (state.doc.textContent.length > 0) return null
        return DecorationSet.create(state.doc, [
          Decoration.node(0, state.doc.content.size, {
            "data-placeholder": text,
          }),
        ])
      },
    },
  })
}

type RelativeSelection = ReturnType<typeof getRelativeSelection>

// Y.StackItem is not exported from yjs's public types; only its `meta` map is
// needed, and it is keyed by whatever object the writer chooses.
interface StackItemLike {
  meta: Map<unknown, unknown>
}

interface TitleUndoState {
  previous: RelativeSelection | null
}

const titleUndoPluginKey = new PluginKey<TitleUndoState>("title-undo")

function bindingOf(state: EditorState): ProsemirrorBinding | null {
  const sync = ySyncPluginKey.getState(state) as
    { binding?: ProsemirrorBinding } | undefined
  return sync?.binding ?? null
}

/**
 * Caret restoration across undo, and nothing else.
 *
 * `yUndoPlugin` is deliberately never installed. Bare, it builds a *second*
 * `Y.UndoManager` over the same fragment; the two stacks desync and the second
 * undo obliterates the `<title>` unrecoverably. Injected with the shared
 * manager, its `view.destroy` calls `undoManager.destroy()` — so blurring a row
 * would wipe the outline's entire history. This replicates the ~15 useful
 * lines and nothing else.
 *
 * The `off` calls are mandatory: the manager outlives every view, so a missing
 * one leaks a listener for every row the user ever focused.
 */
function titleUndoPlugin(undoManager: Y.UndoManager): Plugin<TitleUndoState> {
  return new Plugin<TitleUndoState>({
    key: titleUndoPluginKey,
    state: {
      init: () => ({ previous: null }),
      apply: (_tr, value, oldState, state) => {
        const binding = bindingOf(state)
        if (!binding) return value
        return { previous: getRelativeSelection(binding, oldState) }
      },
    },
    view: (view) => {
      const onAdd = ({ stackItem }: { stackItem: StackItemLike }) => {
        if (view.isDestroyed) return
        const binding = bindingOf(view.state)
        if (!binding) return
        stackItem.meta.set(
          binding,
          titleUndoPluginKey.getState(view.state)?.previous,
        )
      }
      const onPop = ({ stackItem }: { stackItem: StackItemLike }) => {
        if (view.isDestroyed) return
        const binding = bindingOf(view.state)
        if (!binding) return
        const restored = stackItem.meta.get(binding) as
          RelativeSelection | undefined
        if (restored) binding.beforeTransactionSelection = restored
      }
      undoManager.on("stack-item-added", onAdd)
      undoManager.on("stack-item-popped", onPop)
      return {
        destroy: () => {
          undoManager.off("stack-item-added", onAdd)
          undoManager.off("stack-item-popped", onPop)
        },
      }
    },
  })
}

// --- Keyboard ---------------------------------------------------------------

/**
 * What the view needs from the outline. Read through a ref so the mount effect
 * never depends on a callback identity: the node snapshot is rebuilt on every
 * keystroke, and a remount mid-word loses the caret.
 */
export interface TitleKeyHandlers {
  /** Enter and Escape. Both leave insert mode; neither restores anything. */
  exitInsert: () => void
  /** Tab / Shift+Tab. Absent means "let the browser keep Tab". */
  indent?: () => void
  outdent?: () => void
  /**
   * An arrow pressed with the caret already at the first/last character.
   * Return true when the active row actually moved. Absent, or false, leaves
   * the keystroke unclaimed.
   */
  moveActive?: (direction: "up" | "down") => boolean
  /** What the row's own NodeStyle says about `key`. */
  rowStyleOn: (key: TitleToggleKey) => boolean
}

const FORMAT_BINDINGS: [string, TitleToggleKey][] = [
  ["format.bold", "bold"],
  ["format.italic", "italic"],
  ["format.strikethrough", "strikethrough"],
  ["format.code", "code"],
]

const DATE_BINDINGS: [string, () => string][] = [
  ["insert.date", currentDateString],
  ["insert.time", currentTimeString],
  ["insert.datetime", () => `${currentDateString()} ${currentTimeString()}`],
]

/**
 * Home / End, and Shift+Home / Shift+End.
 *
 * These have to be claimed. Left to the browser inside a contenteditable that
 * lives in a virtualized scroll container, they scroll the *container* to the
 * top or the bottom instead of moving the caret — and when that scroll takes
 * the active row out of the ~35-row window, the row unmounts, this view is
 * destroyed and the user is dropped back to nav mode mid-edit. The `<input>`
 * this replaced had no such problem.
 *
 * The single-line schema is what makes them unambiguous: "start of line" and
 * "start of document" are the same position.
 */
function lineEdgeCommand(toEnd: boolean, extend: boolean): Command {
  return (state, dispatch) => {
    const edge = toEnd
      ? Selection.atEnd(state.doc)
      : Selection.atStart(state.doc)
    const selection = extend
      ? TextSelection.create(state.doc, state.selection.anchor, edge.head)
      : edge
    if (dispatch) dispatch(state.tr.setSelection(selection).scrollIntoView())
    return true
  }
}

function titleKeymapPlugin(
  handlersRef: React.RefObject<TitleKeyHandlers | null>,
  undoManager: Y.UndoManager | undefined,
): Plugin {
  return new Plugin({
    props: {
      // A `handleKeyDown` prop rather than a `keymap`, so the remappable
      // chords keep going through matchesBinding and stay remappable.
      // ProseMirror only runs its edit handlers while the view is editable,
      // which is exactly the mode split wanted here: in nav mode every key
      // below falls straight through to dispatchOutlineKey.
      handleKeyDown(view, event) {
        const handlers = handlersRef.current
        if (!handlers) return false
        const bindings = getBindings()
        const match = (id: string) => {
          const binding = bindings[id]
          return binding ? matchesBinding(event, binding) : false
        }
        const modifier = IS_MAC ? event.metaKey : event.ctrlKey
        const bare =
          !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey

        // Enter can never split the row — the schema holds exactly one block —
        // but it still has to be claimed, or it would also reach
        // `node.add-sibling` on the container.
        if (match("insert.confirm") || match("insert.cancel")) {
          handlers.exitInsert()
          return true
        }

        if (event.key === "Tab" && !event.metaKey && !event.ctrlKey) {
          const move = event.shiftKey ? handlers.outdent : handlers.indent
          if (!move) return false
          move()
          return true
        }

        if ((event.key === "ArrowUp" || event.key === "ArrowDown") && bare) {
          const up = event.key === "ArrowUp"
          const selection = view.state.selection
          if (!selection.empty) return false
          const $head = selection.$head
          // Only at the very edge of the title. Registering nav.up/nav.down in
          // INSERT_HANDLERS instead would fire on every arrow press mid-word,
          // because matchesBinding has no notion of a caret.
          const atEdge = up
            ? $head.parentOffset === 0
            : $head.parentOffset === $head.parent.content.size
          if (!atEdge) return false
          return handlers.moveActive?.(up ? "up" : "down") ?? false
        }

        for (const [id, key] of FORMAT_BINDINGS) {
          if (!match(id)) continue
          // No setMode("nav") here, unlike the <input> era: the mark is
          // visible in place now, and leaving insert mode would destroy the
          // view mid-edit and take the selection with it.
          runTitleCommand(view, toggleTitleMark(key, handlers.rowStyleOn(key)))
          return true
        }

        for (const [id, text] of DATE_BINDINGS) {
          if (!match(id)) continue
          runTitleCommand(view, insertTitleText(text()))
          return true
        }

        // Undo/redo MUST be claimed here, and the shared manager is the whole
        // reason this plugin takes one.
        //
        // Not claiming them does not "let them fall through": prosemirror-view's
        // captureKeyDown returns true for Mod-B/I/Y/Z and the caller then calls
        // preventDefault, so `if (e.defaultPrevented) return` on the outline
        // container swallows the chord and INSERT_HANDLERS' node.undo never
        // runs. Measured: six Cmd+Z presses in insert mode changed nothing.
        // Since Escape no longer restores the pre-edit title, that left no way
        // at all to undo a title edit without first leaving the row.
        if (undoManager) {
          if (match("node.redo")) {
            undoManager.redo()
            return true
          }
          if (match("node.undo")) {
            undoManager.undo()
            return true
          }
        }

        if (
          (event.key === "Home" || event.key === "End") &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey
        ) {
          return runTitleCommand(
            view,
            lineEdgeCommand(event.key === "End", event.shiftKey),
          )
        }

        // Claimed and dropped: left alone, the browser injects a <u> that
        // ProseMirror then re-parses away — a visible flash, and a stray
        // attribute in the fragment on the way through.
        if (modifier && event.key === "u") return true

        return false
      },
    },
  })
}

/**
 * The `beforeinput` guard, bound to this title's handlers.
 *
 * The keymap above only sees keystrokes that reach *this* element as a keydown.
 * Bold and Italic also arrive from places it can never observe — the iOS
 * selection callout, the macOS Format menu, and (in a WKWebView) hardware
 * chords that WebCore handles in the web process — and each of those lands as a
 * `beforeinput`. Left alone they rewrite the contenteditable directly; see
 * editor/formatInputGuard.ts for the four ways that corrupts a title, one of
 * which never even reaches the Y.XmlFragment.
 *
 * `rowStyleOn` is read out of the mutable ref at event time rather than closed
 * over, for the same reason `titleKeymapPlugin` takes the ref: `handlers` is a
 * fresh object on every render because the node snapshot is rebuilt on every
 * keystroke, while this plugin is constructed once in the mount effect. A
 * captured `rowStyleOn` would answer for whatever the row's NodeStyle was at
 * mount, and `toggleTitleMark` needs the *current* answer to choose between
 * removing `bold` and writing `notBold` (titleCommands.ts:146-171) — get it
 * wrong and un-bolding a word inside a bold row writes nothing visible.
 */
function titleFormatInputPlugin(
  handlersRef: React.RefObject<TitleKeyHandlers | null>,
): Plugin {
  return new Plugin({
    props: {
      handleDOMEvents: formatBeforeInputProps((key, view) => {
        // Claimed and dropped, exactly like Cmd+U above: titleSchema has no
        // underline mark, and adding one is not a one-liner — it needs a
        // markdown round-trip story (remark has no underline node) plus a
        // TITLE_MARK_NAMES migration for the Yjs delta sanitizer. Swallowing
        // it is what makes the absence honest instead of a flash of <u> that
        // the next re-parse deletes.
        if (key === "underline") return
        const handlers = handlersRef.current
        if (!handlers) return
        // No `undoManager.stopCapturing()` here, deliberately: this follows the
        // keymap's granularity (Cmd+B coalesces with adjacent typing), not
        // SelectionToolbar's, which forces its own undo step because a toolbar
        // click is an isolated gesture (SelectionToolbar.tsx:258-263).
        //
        // Settled, since this comment used to defer the question to Stage 2 and
        // Stage 2 has landed: the two paths did NOT merge, and they should not
        // share a granularity. A callout tap no longer arrives here at all — it
        // comes in over the bridge and reaches `titleFormatOwner.run`, which
        // does force its own step, because the native shell removes WebKit's
        // Format group from the presented menu (ios/OlApp/OlWebView.swift;
        // ios/DESIGN-native-edit-menu.md §11 G0.2, measured by A/B screenshots
        // rather than a builder-tree diff). What still arrives here is
        // keyboard-shaped — hardware chords and the macOS Format menu — so
        // keymap granularity is the right answer for it.
        runTitleCommand(view, toggleTitleMark(key, handlers.rowStyleOn(key)))
      }),
    },
  })
}

// --- Component --------------------------------------------------------------

export interface TitleEditorProps {
  doc: Y.Doc
  nodeId: string
  /**
   * contentEditable. False keeps the view mounted and read-only, which is what
   * leaves the format panel a live selection in nav mode.
   */
  editable: boolean
  handlers: TitleKeyHandlers
  /**
   * Publish this view as the one the FormatPanel acts on. Exactly one mounted
   * editor may do this — the active row's. The note header binds the same
   * fragment and deliberately does not, or it would steal the panel's target.
   */
  registerAsActive?: boolean
  /**
   * The outline's single undo manager, for caret restoration across Cmd+Z.
   * Optional: without it undo still works (it is doc-scoped and ySyncPlugin
   * propagates the change into the view), only the caret does not come back.
   */
  undoManager?: Y.UndoManager
  /**
   * Take DOM focus when this becomes editable, mount included. True for the
   * outline row, where becoming editable *is* the user asking to type. False
   * for the note header, which is permanently editable and would otherwise
   * steal focus from the outline every time the active note changed.
   */
  autoFocus?: boolean
  /** Announced name for the editable surface. */
  ariaLabel: string
  placeholder?: string
  className?: string
  /**
   * Applied to the editable element itself. ProseMirror only touches the style
   * attribute for properties it was given through `attributes`, and it is
   * given none, so React keeps ownership of this.
   */
  style?: React.CSSProperties
  /**
   * Filled with the live view on mount and nulled on teardown, for a caller
   * that needs to reach it directly — focusing or blurring it, mostly. The
   * FormatPanel does not use this; it goes through the registry above, because
   * it renders in a floating portal with no path to a row's ref.
   */
  viewRef?: React.MutableRefObject<EditorView | null>
  /** Called from the view's teardown, after it is destroyed. */
  onDestroy?: () => void
  /**
   * Hide the selection toolbar. The row's context menu is the one thing that
   * sets it: two formatting surfaces over the same range at once is noise, and
   * the panel is the more specific answer to an explicit right-click.
   */
  suppressToolbar?: boolean
}

export const TitleEditor = ({
  doc,
  nodeId,
  editable,
  handlers,
  registerAsActive,
  undoManager,
  autoFocus = true,
  ariaLabel,
  placeholder,
  className,
  style,
  viewRef,
  onDestroy,
  suppressToolbar,
}: TitleEditorProps) => {
  const hostRef = useRef<HTMLDivElement>(null)
  // The view as React state, for the toolbar below. `localViewRef` cannot serve
  // it: a ref assignment renders nothing, and the toolbar has to appear on the
  // commit the view mounts.
  const [view, setView] = useState<EditorView | null>(null)
  // Nothing else in React notices that the selection, `storedMarks` or the DOM
  // focus moved — none of them write to the Y.Doc, so the outline snapshot does
  // not move either, and the toolbar reads all three. `useReducer`'s dispatch is
  // referentially stable, so no effect dep churns on it.
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const localViewRef = useRef<EditorView | null>(null)
  const editableRef = useRef(editable)
  const dirtyRef = useRef(false)
  // The click that asked for insert mode, so the caret lands where the user
  // pointed rather than at the end of the title.
  const pendingClickRef = useRef<{ left: number; top: number } | null>(null)
  // Set by the mount effect, consumed by the editable effect below — the two
  // run in that order within one commit.
  const freshRef = useRef(false)
  // Also set by the mount effect and called from the editable effect: it closes
  // over the view and its format owner, neither of which exists in render.
  const syncFormatMenuRef = useRef<(() => void) | null>(null)

  const handlersRef = useRef<TitleKeyHandlers | null>(handlers)
  handlersRef.current = handlers
  const onDestroyRef = useRef(onDestroy)
  onDestroyRef.current = onDestroy

  const attributes = (readOnly: boolean): Record<string, string> => ({
    // ProseMirror appends this to its own "ProseMirror" class rather than
    // replacing it, which is what lets the doubled .pmTitle selector in the
    // CSS out-specify the global .ProseMirror rules.
    ...(className ? { class: className } : {}),
    role: "textbox",
    "aria-label": ariaLabel,
    "aria-multiline": "false",
    // 32px rows and red squiggles interact badly, and the note body is where
    // prose actually gets written.
    spellcheck: "false",
    ...(readOnly ? { "aria-readonly": "true" } : {}),
  })
  const attributesRef = useRef(attributes)
  attributesRef.current = attributes

  // Mount. Deps are the identity of the bound fragment and nothing else — not
  // the node, not a callback. The snapshot rebuilds on every keystroke, so an
  // unstable dep here would remount the view mid-word.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    // The mount is where an attribute key with no matching schema mark costs
    // you the whole title, so this is the last chance to drop one.
    sanitizeTitleFragmentOnce(doc, nodeId)
    const fragment = getTitlesMap(doc).get(nodeId)
    // No lazy creation. A `titles.set` racing on two devices is whole-value
    // last-writer-wins and loses one side's text; a node with no fragment is
    // repaired by the migration pass on the next load and renders read-only
    // until then, which is what an unmounted view already does.
    if (!fragment) return

    const { doc: pmDoc, mapping } = initProseMirrorDoc(fragment, titleSchema)
    const plugins: Plugin[] = [
      ySyncPlugin(fragment, { mapping }) as Plugin,
      titleKeymapPlugin(handlersRef, undoManager),
      // Beside the keymap on purpose. Bold, Italic and Underline are claimed
      // twice over — once here off `beforeinput`, once above off `keydown` —
      // because those are two independent ways the same intent reaches this
      // view, and neither one sees the other's sources. Read them together or
      // they drift.
      titleFormatInputPlugin(handlersRef),
      backtickCodeRule(),
      pasteFlattenPlugin(),
      clearMarksOnEmptyPlugin(),
      titleLinkPlugin(),
    ]
    if (undoManager) plugins.push(titleUndoPlugin(undoManager))
    if (placeholder) plugins.push(placeholderPlugin(placeholder))

    let view: EditorView | null = null
    view = new EditorView(
      { mount: host },
      {
        state: EditorState.create({ doc: pmDoc, plugins }),
        editable: () => editableRef.current,
        attributes: attributesRef.current(!editableRef.current),
        dispatchTransaction: (transaction) => {
          if (!view) return
          if (transaction.docChanged) dirtyRef.current = true
          view.updateState(view.state.apply(transaction))
          // Nothing else in React notices that the selection or storedMarks
          // moved: neither writes to the Y.Doc, so the outline snapshot does
          // not move either, and the format panel's buttons read both.
          if (registerAsActive && !transaction.docChanged) {
            notifyTitleViewChanged()
          }
          // Unconditional, unlike the guard above. The toolbar's own clicks ARE
          // docChanged, and it has to re-read its button states after them.
          bump()
          // Unconditional for the same reason, and free for the view that does
          // not own the native menu: `refreshFormatMenu` is identity-checked,
          // so the other title view over this fragment costs one `!==` per
          // keystroke here and never reads a selection or serializes a payload
          // (src/formatIntent.ts). A refresh and not a claim — typing must not
          // take a slot that a focus change gave to someone else.
          refreshFormatMenu(view)
        },
      },
    )
    localViewRef.current = view
    setView(view)
    freshRef.current = true

    // What the iOS selection callout formats when it is opened over this title.
    // Built here because it captures the view, and it is the view that serves
    // as its identity token (src/titleFormatOwner.ts).
    const formatOwner = makeTitleFormatOwner(
      view,
      () => handlersRef.current?.rowStyleOn,
      undoManager,
    )
    // Claim when this view is the one a format verb should reach, and otherwise
    // re-state the menu — which publishes "nothing to offer" when we are still
    // the owner, and costs one identity compare when we are not.
    //
    // The claim is NOT gated on `registerAsActive`. The registry's single slot
    // is the active row's alone, but a format verb has to reach whichever of
    // the two views over this fragment holds DOM focus, and the note header is
    // as legitimate a target as the row (src/formatIntent.ts).
    const syncFormatMenu = () => {
      if (formatOwner.active()) claimFormatOwner(formatOwner)
      else refreshFormatMenu(formatOwner.token)
    }
    syncFormatMenuRef.current = syncFormatMenu
    // Once here, before any event, because a view can mount into a host that
    // already holds DOM focus — and then no focus event ever fires.
    //
    // The editable effect below syncs on both of its exits and covers the
    // ordinary paths, but its dep list is not this one's: a change to
    // `undoManager`, `placeholder`, `registerAsActive` or `viewRef` re-runs the
    // mount effect *alone*. That is not hypothetical: the note header's
    // placeholder is a translated string (NoteHeader.tsx:121), so switching
    // language remounts its view — EditorView.tsx's `useLingui` is what
    // re-renders that subtree — while `editable`, `doc`, `nodeId` and
    // `autoFocus` all stay put and the editable effect never runs.
    // Measured in jsdom by re-rendering a focused editable title with a new
    // placeholder: the successor is `document.activeElement` the instant it
    // mounts, no focus and no blur fire, and without this line the native menu
    // reads "nothing to offer" over a title the user is still typing in.
    // `EditorView.destroy()` on a `mount:`-style view removes the
    // `contenteditable` attribute without moving focus, which is the mechanism
    // behind both that and StrictMode's one-focus-event-across-two-views.
    syncFormatMenu()

    // `mount: host` makes the host itself the contenteditable, so
    // `view.dom === host`. focus and blur do not bubble and dispatch no
    // transaction, so these two listeners are the whole focus signal — and
    // `view.hasFocus()` is what arbitrates between this toolbar and the note
    // header's over the same fragment.
    //
    // The same signal drives the native menu, and one thing it does NOT need to
    // do is second-guess the blur: presenting the iOS callout and tapping an
    // item fire no focusout and no window blur at all
    // (ios/DESIGN-native-edit-menu.md §11 G0.4, measured on 26.5). A blur here
    // is a real one, so deactivating on it is right.
    const onFocusChange = () => {
      bump()
      syncFormatMenu()
    }
    host.addEventListener("focus", onFocusChange)
    host.addEventListener("blur", onFocusChange)
    // Both published before destroy is ever possible, and both cleared below
    // before it happens: the panel must never reach a view whose docView is
    // already gone.
    if (viewRef) viewRef.current = view
    if (registerAsActive) registerTitleView(nodeId, view)

    const mounted = view
    return () => {
      host.removeEventListener("focus", onFocusChange)
      host.removeEventListener("blur", onFocusChange)
      if (viewRef) viewRef.current = null
      if (registerAsActive) unregisterTitleView(mounted)
      // Before `destroy()`, matching the ordering above, and identity-checked
      // for a reason the registry's own comment does not cover: the note header
      // binds this same fragment and may hold the slot. Clicking a different
      // outline row unmounts the *old row's* view while the header is still
      // focused and still the rightful owner, and an unchecked release would
      // clear its claim (src/formatIntent.ts).
      releaseFormatOwner(mounted)
      mounted.destroy()
      localViewRef.current = null
      setView(null)
      // `modifiedAt` is read nowhere in src/, so this is hygiene rather than a
      // visible feature — but touchNode runs on its own untracked origin,
      // because a timestamp must never become an undo step.
      if (dirtyRef.current) {
        dirtyRef.current = false
        touchNode(doc, nodeId)
      }
      onDestroyRef.current?.()
    }
  }, [doc, nodeId, undoManager, placeholder, registerAsActive, viewRef])

  // Mode changes go through setProps. A remount would lose the caret, and
  // ProseMirror caches `editable` until the props are replaced.
  useEffect(() => {
    editableRef.current = editable
    const view = localViewRef.current
    if (!view) return
    view.setProps({
      editable: () => editableRef.current,
      attributes: attributesRef.current(!editable),
    })
    const fresh = freshRef.current
    freshRef.current = false
    // A transition into editable is always the user asking to type. A view
    // that mounts already editable only is when the caller says so.
    if (!editable || (fresh && !autoFocus)) {
      // On this return, not after the effect, and this is the whole reason the
      // native menu needs a hook here at all: leaving insert mode is a
      // `setProps` call, not a transaction, and Escape does not blur — so
      // neither `dispatchTransaction` nor the focus listeners fire, and nothing
      // else would ever tell the native side that the row it is offering Bold
      // over has gone read-only. The design's "at the end of the editable
      // effect" would be skipped by exactly this return.
      syncFormatMenuRef.current?.()
      return
    }
    view.focus()
    const click = pendingClickRef.current
    pendingClickRef.current = null
    const at = click ? view.posAtCoords(click)?.pos : undefined
    const selection =
      at === undefined
        ? Selection.atEnd(view.state.doc)
        : TextSelection.near(view.state.doc.resolve(at))
    view.dispatch(view.state.tr.setSelection(selection).scrollIntoView())
    // The mirror image: entering insert mode. The dispatch above refreshes, but
    // a refresh is identity-checked and this view may not own the slot yet —
    // and `view.focus()` fires no focus event when the host was already the
    // active element, which is the case whenever a remount happens mid-edit.
    syncFormatMenuRef.current?.()
    // doc/nodeId are here because moving the active row while staying in
    // insert mode remounts the view above without `editable` changing, and a
    // fresh view has neither focus nor a caret.
  }, [editable, doc, nodeId, autoFocus])

  return (
    <>
      <div
        ref={hostRef}
        style={style}
        // React rather than a ProseMirror `handleDOMEvents` prop: this has to
        // fire in nav mode too, where the view is not editable and ProseMirror
        // runs none of its own input handling — and a non-editable <a> is
        // exactly the case where a bare click WOULD navigate the SPA away.
        onClick={activateTitleLink}
        onMouseDown={(e) => {
          if (editableRef.current || e.button !== 0) return
          pendingClickRef.current = { left: e.clientX, top: e.clientY }
        }}
      />
      {/* Renders nothing in place — the toolbar is a FloatingPortal. It lives
          here rather than in OutlineView because that is exactly what makes it
          work for the note header too: it holds `view` directly and never
          competes for titleViewRegistry's single nodeId-keyed slot. It also
          unmounts in the same commit as this component, which is the whole
          answer to the virtualizer destroying an active row's view. */}
      <TitleSelectionToolbar
        view={view}
        suppressed={suppressToolbar}
        rowStyleOn={handlers.rowStyleOn}
        undoManager={undoManager}
      />
    </>
  )
}
