// Adapts one title `EditorView` to the native edit menu's `FormatOwner`
// contract: what verbs to offer over the current selection, and what to run
// when one is tapped.
//
// Its own file rather than a section of titleCommands.ts, whose header promises
// "Pure ProseMirror — no React, no Yjs, no DOM" (src/titleCommands.ts:1-11).
// This needs the `Y.UndoManager` to force an undo step and lingui to translate
// the item titles, so it would break both halves of that promise.
//
// Everything here answers from the live `EditorState` at call time. Nothing is
// captured at menu-build time and replayed later, which is what makes a stale
// native cache unable to produce a wrong write: it can only offer the wrong
// *list*, and every verb on it is re-resolved against the current selection
// when it fires (ios/DESIGN-native-edit-menu.md §6).

import type * as Y from "yjs"
import type { EditorView } from "@milkdown/prose/view"
import { t } from "@lingui/core/macro"
import {
  clearTitleMarksInSelection,
  runTitleCommand,
  toggleTitleMark,
  type TitleToggleKey,
} from "./titleCommands"
import type { FormatKey, FormatMenuItem, FormatOwner } from "./formatIntent"

/**
 * Every verb the title publishes, always, whatever the selection is.
 *
 * **The list is unconditional and the order is a measured decision.** Both
 * halves are load-bearing and neither is obvious, so both are written down.
 *
 * *Unconditional*, and this changed during Stage 2. An earlier shape offered
 * `bold`/`italic`/`strikethrough` at a caret and added `code`/`clear` over a
 * range, on the grounds that both of those decline a collapsed selection
 * (`clearTitleMarksInSelection` returns false — src/titleCommands.ts:219-221 —
 * and `code` has no row-level form, src/titleCommands.ts:30-31) and a dead row
 * costs a slot. That reasoning weighs the wrong two outcomes against each
 * other. See `FormatOwner.items` (src/formatIntent.ts) for the full argument;
 * the short version is that the native menu is built synchronously from an
 * asynchronously pushed cache, so a selection-dependent list can be stale — and
 * on native a verb missing from the callout is unreachable by any route at all,
 * because the web pill is suppressed there and iOS has no FormatPanel, while a
 * verb that is present and declines is one inert tap.
 *
 * *Order*, measured on the iOS 26.5 simulator
 * (ios/DESIGN-native-edit-menu.md §11 G0.5): the compact callout bar holds five
 * slots plus a `›` chevron and WebKit takes three of them, so over a range
 * exactly **two** custom verbs reach page one
 * (`Cut | Copy | Paste | Bold | Italic ›`) and at a caret only **one**
 * (`Paste | Select | Select All | Bold ›`). Publishing fewer verbs does not buy
 * a third slot — the rest are one chevron tap away regardless — so the only
 * thing that matters is which two are first. Bold and Italic, because they are
 * the two WebKit itself put there before Stage 1 removed the Format group.
 */
const VERBS: FormatKey[] = [
  "bold",
  "italic",
  "strikethrough",
  "code",
  "clear",
]

/**
 * Translated at call time, never cached.
 *
 * `t` reads the active catalog when it runs, and `items()` runs on every
 * refresh, so the titles follow the locale for free. The gap this leaves is
 * narrow and worth naming: `TitleEditor` does not subscribe to lingui and is
 * not keyed on the locale the way the Crepe editor is
 * (src/components/EditorView.tsx:412-417), so switching language mid-session
 * leaves the *already pushed* native menu in the old language until the next
 * claim or refresh — the next focus change, transaction or mode flip repairs
 * it. Nothing here forces that refresh, and pretending otherwise would be worse
 * than the delay.
 */
function titleOf(key: FormatKey): string {
  switch (key) {
    case "bold":
      return t`Bold`
    case "italic":
      return t`Italic`
    case "strikethrough":
      return t`Strikethrough`
    case "code":
      return t`Inline code`
    case "clear":
      return t`Clear formatting`
  }
}

/**
 * @param view the title's live view; also the owner's identity token.
 * @param getRowStyleOn a getter, not a value. `TitleEditor` keeps its handlers
 *   in a mutable ref because the object identity churns on every render — the
 *   node snapshot is rebuilt on every keystroke (src/components/
 *   TitleEditor.tsx:285-289) — while this owner is built once in the mount
 *   effect. A captured `rowStyleOn` would answer for whatever the row's
 *   NodeStyle was at mount.
 * @param undoManager the outline's single manager, or `undefined` in the note
 *   header, which is passed none (src/components/EditorView.tsx:405-410).
 */
export function makeTitleFormatOwner(
  view: EditorView,
  getRowStyleOn: () => ((key: TitleToggleKey) => boolean) | undefined,
  undoManager: Y.UndoManager | undefined,
): FormatOwner {
  const rowOn = (key: TitleToggleKey) => getRowStyleOn()?.(key) === true

  // No caret-vs-range predicate here any more, and its absence is the point.
  // This file used to carry one — `empty || doc.textBetween(from, to) === ""`,
  // a second copy of the expression the web pill gates on
  // (src/components/SelectionToolbar.tsx:419-420) rather than the shared
  // definition its comment claimed. With `items()` unconditional and `empty`
  // off the wire there is nothing left for it to decide, so the duplicate is
  // deleted rather than extracted: the honest fix for two copies of a predicate
  // is one copy, and one copy is what the pill still has.

  return {
    token: view,
    surface: "title",

    active: () => {
      if (view.isDestroyed) return false
      // Nav mode. A read-only title must offer no format verbs: Escape leaves
      // the view mounted with a live selection precisely so the FormatPanel can
      // still read it (src/components/TitleEditor.tsx:1-7), and a callout over
      // that selection would otherwise format a row the user is not editing.
      if (!view.editable) return false
      // Focus alone, with no `|| !document.hasFocus()` escape hatch.
      //
      // The design called for one, on the theory that presenting a UIKit menu
      // blurs the web view and that a blur had to be told apart from an in-page
      // focus move. Measured on iOS 26.5 (ios/DESIGN-native-edit-menu.md §11
      // G0.4): presenting the callout and tapping an item produce **zero**
      // focusout and zero window blur, `document.hasFocus()` stays true, and
      // the selection is byte-identical at build time and inside the handler.
      // There is no blur to discriminate, so the clause would only widen
      // `active` to cover a case that does not occur — and it would keep the
      // menu live while the user is in another app.
      return view.hasFocus()
    },

    items: () =>
      VERBS.map((key): FormatMenuItem => ({ key, title: titleOf(key) })),

    run: (key) => {
      // Belt and braces, and no longer the only thing standing here.
      // `runFormatIntent` now asks `active()` before it dispatches
      // (src/formatIntent.ts), and `active()` is the stricter test — it is
      // false whenever this is, plus whenever the view has lost focus. So this
      // line is redundant against every route that exists today.
      //
      // It is kept because it is a guard on the *write*, one call away from
      // `runTitleCommand`, while `active()` is a guard on the *route*. This
      // owner is handed out as a plain object; anything that ever calls `run`
      // without going through the slot — a test, a future body owner reusing
      // this adapter, a second intent path — gets the nav-mode refusal for
      // free. `view.isDestroyed` earns its place the same way and is doubled
      // again inside `runTitleCommand` (src/titleCommands.ts:278).
      if (view.isDestroyed || !view.editable) return
      // Its own undo step, matching the pill's clicks
      // (src/components/SelectionToolbar.tsx:258-261) rather than the keymap's
      // coalescing. A menu tap is an isolated gesture; a Cmd+B mid-word is part
      // of the typing around it. A no-op in the note header, which is passed no
      // manager — same as its Cmd+B already, and threading one in is a separate
      // change with its own consequences (ios/DESIGN-native-edit-menu.md §9).
      undoManager?.stopCapturing()
      runTitleCommand(
        view,
        key === "clear"
          ? clearTitleMarksInSelection()
          : // `rowOn` is load-bearing, not a courtesy argument: turning bold
            // OFF inside a bold ROW has to write the `notBold` mark, because
            // there is no `bold` mark on the word to remove — the row's
            // NodeStyle is what paints it (src/titleCommands.ts:146-171).
            // Passing false here would dispatch a transaction that changes
            // nothing visible.
            toggleTitleMark(key satisfies TitleToggleKey, rowOn(key)),
      )
      // Deliberately no `view.focus()` afterwards. It runs `selectionToDOM`,
      // which would write `state.selection` back over whatever the callout left
      // — and §11 G0.4 measured that the callout leaves it exactly as it was,
      // so there is nothing to repair. It also arrives outside a user gesture,
      // so it could not re-present the keyboard even if focus had been lost.
      //
      // For the same measurement there is no `restoreIfCollapsed` here either.
      // The design carried one, written against the assumption that presenting
      // the menu might collapse the selection; it does not. Restoring a
      // remembered range would only ever fire when the live selection has
      // legitimately moved, i.e. it could only turn a no-op into a wrong write.
      // If a future iOS does break this, the intended answer is the design's
      // F3: `run` declines rather than guessing (§7 Fallbacks).
    },
  }
}
