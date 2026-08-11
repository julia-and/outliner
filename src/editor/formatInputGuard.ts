// Stops WebKit's own editing commands from rewriting the DOM behind
// ProseMirror's back.
//
// prosemirror-view does listen for `beforeinput`, but it acts on exactly one
// thing: a Chrome-Android `deleteContentBackward` workaround
// (node_modules/prosemirror-view/src/input.ts:861-882). Every other inputType
// — `formatBold`, `formatItalic`, `formatUnderline` included — falls straight
// through to WebKit's built-in editing command, which mutates the
// contenteditable directly; `DOMObserver` then re-parses whatever WebKit left
// behind and turns it into a transaction nobody asked for. Four distinct
// failures come out of that path, and only the first is obvious:
//
//  1. Underline is a silent no-op. Neither schema in this app has the mark, so
//     the injected <u> is parsed away again — a visible flash, and a stray
//     element in the fragment on the way through. This is precisely the
//     failure `TitleEditor` already answers for the keyboard by claiming Cmd+U
//     in its keymap (src/components/TitleEditor.tsx:440-443). Everything below
//     is that one defence generalised to the sources a keymap cannot see: the
//     iOS selection callout, the macOS Format menu, and hardware chords inside
//     the Crepe body, none of which arrive as a keydown this app can read.
//
//  2. Un-bolding a word inside a bold ROW becomes unreachable. That action is
//     not "remove the bold mark" — the word carries no mark, the row's
//     NodeStyle does — it is "write `notBold`" (src/titleCommands.ts:138-171),
//     and `notBold` has a deliberately empty parseDOM so that pasted HTML can
//     never invent one (src/titleSchema.ts:69-73). WebKit strips a <b> that
//     was never there, the re-parse produces no mark at all, and the row style
//     paints the word bold again.
//
//  3. Bold and italic *look* like they work, by luck: both schemas parse
//     <b>/<strong> and <i>/<em>, so the round trip usually lands something.
//     But it lands as a single re-parsed DOM change, which skips the
//     two-transaction split `applyMarkChange` performs on purpose
//     (src/titleCommands.ts:282-338). y-prosemirror decides whether a run
//     needs writing to Yjs by comparing mark *counts*, so a same-count swap
//     reads as "unchanged" and never reaches the `Y.XmlFragment`: correct in
//     the view, absent from the document, gone on the next remount.
//
//  4. In the Crepe body the mark WebKit writes is not necessarily the mark the
//     Milkdown command would have written — no attrs, no `marker`, no input
//     rule having run — so the markdown serializer sees a shape none of the
//     editor's own paths produce.
//
// The fix is one prop. `handleDOMEvents` handlers are collected and run before
// ProseMirror's own handler for the same event, and the built-in handler is
// skipped entirely once a custom one claims it (input.ts:84-88 runs the custom
// handlers, :101-105 is the `if (!runCustomHandler(...))` gate). For this prop
// alone the handler is responsible for calling `preventDefault` itself — the
// view does not do it for you — which is exactly the lever needed here:
// cancelling the event is what kills WebKit's editing command, and routing to
// the app's real command is what makes the gesture do the right thing instead.
//
// Deliberately unconditional: browser and native, both editors, all three
// ProseMirror surfaces. It carries no dependency on the native shell, which is
// why it is the one part of the iOS edit-menu work that ships on its own
// (ios/DESIGN-native-edit-menu.md, §7 Stage A).
//
// Scope, stated narrowly on purpose: this closes WebKit's *Format group*. It
// does not close the class. `historyUndo` and `historyRedo` arrive the same
// way — WebKit's Edit ▸ Undo, the iOS three-finger swipe, shake-to-undo — and
// on the title they reach no handler at all: the Crepe body inherits
// prosemirror-history's own `beforeinput` claim on those two inputTypes
// (prosemirror-history/src/history.ts:409-419) through Crepe's `.use(history)`,
// while the title deliberately installs no prosemirror-history and claims
// undo/redo off the keymap only (TitleEditor.tsx:417-426). A WebKit-level undo
// over a focused title therefore reverts the contenteditable, gets re-parsed as
// a new forward change, and leaves Y.UndoManager describing history the user
// can no longer see — text loss, not just mark loss. That is
// ios/DESIGN-native-edit-menu.md §10.9 and it is not fixed here.

import type { EditorProps, EditorView } from "@milkdown/prose/view"

/**
 * The three the iOS callout's `.format` group emits, per the Input Events spec
 * and ios/DESIGN-native-edit-menu.md §5.4. Unverified against a device from
 * here — jsdom produces no `beforeinput` of its own — and getting one wrong
 * fails open: an inputType missing from the lookup is simply not claimed.
 */
export type FormatInputKey = "bold" | "italic" | "underline"

// An explicit lookup, not a `inputType.startsWith("format")` test.
// `formatBackColor`, `formatFontName`, `formatJustifyCenter` and a dozen more
// share the prefix and have no command on this side; swallowing one of those
// would turn a bug we can see into an input that silently does nothing.
//
// Two neighbours were considered and rejected. `formatStrikeThrough` and
// `formatRemove` have real commands here (`toggleTitleMark("strikethrough")`,
// `clearTitleMarksInSelection`), but no WebKit surface is known to emit them
// over a WKWebView selection — the callout's Format group is BIU only. If a
// device ever proves otherwise they belong in this table, and the symptom will
// be the same DOM-rewrite corruption described above.
const FORMAT_INPUT_TYPES: Record<string, FormatInputKey> = {
  formatBold: "bold",
  formatItalic: "italic",
  formatUnderline: "underline",
}

/**
 * A `handleDOMEvents` prop object that claims the three format inputTypes and
 * hands each one to `run`.
 *
 * `run` returns nothing, and the type says so rather than a comment: a
 * recognised inputType is swallowed whether or not the command behind it did
 * anything. Handing `formatBold` back to WebKit whenever our command declined
 * — inside a code block, over a `NodeSelection`, or for an underline no schema
 * here has a mark for — would re-open the exact DOM rewrite this module exists
 * to close, and would do it only in the cases nobody exercises by hand.
 *
 * `run` is handed the view rather than capturing one, because on the title
 * side this plugin is built for `EditorState.create` — before the `EditorView`
 * it will belong to exists (src/components/TitleEditor.tsx:626-647).
 */
export function formatBeforeInputProps(
  run: (key: FormatInputKey, view: EditorView) => void,
): NonNullable<EditorProps["handleDOMEvents"]> {
  return {
    beforeinput: (view: EditorView, event: Event) => {
      // Guarded rather than assumed: `beforeinput` is an InputEvent in every
      // browser that fires it, but jsdom and synthetic dispatches in tests can
      // hand over a plain Event, and reading `.inputType` off one of those
      // yields undefined — which the lookup below already treats as "not ours".
      const key = FORMAT_INPUT_TYPES[(event as InputEvent).inputType]
      if (!key) return false
      // `handleDOMEvents` is NOT gated by `view.editable`: `runCustomHandler`
      // runs ahead of the editable check in `dispatchEvent`
      // (prosemirror-view/src/input.ts:101-103), unlike `handleKeyDown`, which
      // is reached only through `editHandlers`. So this has to gate itself, or
      // a title in nav mode — read-only, arrow keys driving the outline — would
      // still take a Bold from the macOS Format menu. prosemirror-history's own
      // beforeinput handler carries the same guard for the same reason.
      if (!view.editable) return false
      event.preventDefault()
      run(key, view)
      return true
    },
  }
}
