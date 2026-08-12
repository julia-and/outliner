// Where a format verb tapped in the iOS selection callout finds the editor it
// belongs to.
//
// The callout is built by UIKit, outside React and outside every ProseMirror
// view. `App` owns the single native command handler (src/native.ts, wired in
// src/hooks/useNativeShell.ts) and holds no `EditorView`, and there is no path
// from there down into a virtualized row — so the editors publish upward
// instead of the handler reaching down.
//
// NOT `titleViewRegistry`, and the reasons are structural rather than stylistic
// (src/titleViewRegistry.ts:11-14): it is nodeId-keyed, only the *active row's*
// editor may claim it, it carries neither the row's `rowStyleOn` nor the
// outline's `Y.UndoManager`, and the note header is deliberately barred from it
// — a second claimant would satisfy OutlineRow's `!getTitleView(node.id)`
// destroy-check forever and strand the outline in insert mode with no editor
// (src/components/OutlineRow.tsx:242-249). The note header IS a legitimate
// owner here, because it can hold DOM focus and format a selection. Two
// different questions, so two different slots.
//
// Two concepts live in this file and conflating them is the bug it exists to
// avoid:
//
//   - **Ownership is STICKY.** Released only by the next claimant or by an
//     identity-checked teardown — never by a blur. The row's editor and the
//     note header's bind the *same* `Y.XmlFragment` (src/components/
//     EditorView.tsx:401-410), and either may own. Header focused, then the
//     user clicks a different outline row: the *old row's* `TitleEditor`
//     unmounts and its cleanup runs while the header is still focused and still
//     the rightful owner. An unconditional `owner = null` there would clear a
//     claim belonging to a view that is still on screen. Hence
//     `releaseFormatOwner` takes the token, exactly as `unregisterTitleView`
//     takes the view (src/titleViewRegistry.ts:39-43).
//
//   - **`active` is LIVE.** It has to be false in nav mode, and nothing here
//     can notice that on its own: Escape does not blur and dispatches no
//     transaction, because `TitleEditor` changes mode through `view.setProps`
//     (src/components/TitleEditor.tsx:789-798). The editable effect therefore
//     calls `refreshFormatMenu` explicitly. Deriving `active` from "the
//     selection is non-empty" — which an earlier draft of the design did —
//     offers Bold over a static row and then formats the previous row's range.
//
// This module imports nothing, and that is a constraint rather than an
// accident. It is in every browser build too, where `publish` is null and
// `emit` returns before it can call into an owner at all. The whole browser
// cost of the feature is one object allocated per focus change and one null
// check per transaction.

/**
 * The verbs the title surface can be asked to perform.
 *
 * Deliberately not `TitleToggleKey` (src/titleCommands.ts:31): that type is the
 * four *toggles*, and `clear` is a different command with a different shape —
 * `clearTitleMarksInSelection`, which takes no key and declines at a caret
 * (src/titleCommands.ts:219-226). Anything consuming a `FormatKey` has to
 * branch on `clear` before it can narrow to a toggle.
 */
export type FormatKey = "bold" | "italic" | "strikethrough" | "code" | "clear"

/** One row of the native menu. `title` rides the wire already translated. */
export type FormatMenuItem = { key: FormatKey; title: string }

/**
 * The `setFormatMenu` payload, verbatim — see ios/DESIGN-native-edit-menu.md §3
 * for the contract this half implements.
 *
 * A `type` alias rather than an `interface`: only an alias picks up the
 * implicit index signature that makes it assignable to `notifyNative`'s
 * `Record<string, unknown>` payload parameter.
 *
 * No field here may be named `type`. `window.ol.call` flattens the payload with
 * `Object.assign({ type }, payload || {})` (ios/OlApp/WebShell.swift:51-53), so
 * a `type` key would overwrite the message name itself.
 */
export type FormatMenuState = {
  /** `null` means "contribute nothing" — the plain WebKit callout. */
  surface: "title" | "body" | null
  items: FormatMenuItem[]
}

export interface FormatOwner {
  /**
   * Identity for the checked release and the checked refresh. The `EditorView`
   * itself serves, and every caller in this app passes one.
   */
  token: object
  surface: "title" | "body"
  /** Alive, editable, and holding DOM focus. See the LIVE note in the header. */
  active: () => boolean
  /**
   * Every verb this surface can be asked to perform, in the order the native
   * menu should show them. **Not selection-dependent, and that is the contract
   * rather than an implementation detail of any one owner.**
   *
   * The design (ios/DESIGN-native-edit-menu.md §6) originally had the title
   * publish three verbs at a caret and five over a range, and §6's own last
   * paragraph named making the list unconditional as the fallback. It is now
   * what ships, because a selection-dependent list puts the LIST on the wrong
   * side of the race §6 designs out for state:
   *
   *   - `buildMenu(with:)` is synchronous and reads a cache that arrives
   *     asynchronously, so the list can be older than the selection it is
   *     describing. §6's answer to that is "degradation is missing, never
   *     wrong" — true of a *verb*, which is re-resolved against the live editor
   *     when it fires, and false of the *list*, which is what decides whether a
   *     verb is reachable at all.
   *   - On native there is no other surface to fall back to. The web pill is
   *     suppressed (src/components/SelectionToolbar.tsx) and iOS has no
   *     FormatPanel, so a verb missing from the callout has NO reachable
   *     surface — the user cannot get at it by any route. A verb that is
   *     present and declines is merely inert: `clear` at a caret is
   *     `clearTitleMarksInSelection` returning false (src/titleCommands.ts),
   *     one tap that does nothing.
   *
   * Trading a silent unreachable-verb failure for an occasional inert row is
   * the deliberate call, and it is cheap in the other direction too: with the
   * caret↔range flip gone, the only things left that *trigger an emit* are a
   * claim, a release and an `active` flip. A locale change alters what the
   * next emit produces (titleFormatOwner.ts caches the labels on
   * `i18n.locale`) without emitting on its own.
   */
  items: () => FormatMenuItem[]
  /**
   * Perform `key`. Called only with a key this owner published, but it is still
   * responsible for its own preconditions — the cache the tap came from can be
   * older than the editor's current state.
   */
  run: (key: FormatKey) => void
}

let owner: FormatOwner | null = null
let publish: ((state: FormatMenuState) => void) | null = null

/**
 * Installed by `useNativeShell`, and only when `isNative()`. Never installed in
 * a browser, which is what makes every other export here free there.
 *
 * Emits on install so a freshly loaded page re-states its menu to a native side
 * that has been running since before the page existed — `NativeBridge` is a
 * `@StateObject` (ios/OlApp/RootView.swift) and its cache survives every
 * dev-server reload.
 *
 * Returns its own unregister rather than accepting a `null`, and that is what
 * makes this slot identity-checked like the two others of its shape in this
 * codebase — `setNativeCommandHandler` (src/native.ts) and
 * `unregisterTitleView` (src/titleViewRegistry.ts). Clearing unconditionally is
 * only safe while there is exactly one registrant, and StrictMode alone breaks
 * that assumption: it runs the effect mount→unmount→mount, so the first
 * install's cleanup lands *after* the second install. An unconditional
 * `publish = null` there would silence the bridge for the life of the page,
 * with the menu simply never updating and nothing to say why.
 */
export function setFormatPublisher(
  fn: (state: FormatMenuState) => void,
): () => void {
  publish = fn
  emit()
  return () => {
    // No `emit()` after this: `emit` returns at its own `if (!publish)`, so a
    // push here would be unreachable rather than merely redundant.
    if (publish !== fn) return
    publish = null
  }
}

/** Take the slot. The previous owner is dropped without being consulted. */
export function claimFormatOwner(next: FormatOwner): void {
  owner = next
  emit()
}

/**
 * Give up the slot, but only if `token` still holds it.
 *
 * Identity-checked for the same reason `unregisterTitleView` is
 * (src/titleViewRegistry.ts:34-43), though not for the same scenario — see the
 * row/header pair in the header comment above.
 */
export function releaseFormatOwner(token: object): void {
  if (owner?.token !== token) return
  owner = null
  emit()
}

/**
 * Re-read and re-publish, if `token` owns the slot.
 *
 * The check is what keeps this callable from a hot path. Both title views
 * refresh from `dispatchTransaction`, so on every keystroke the one that does
 * *not* own the slot must cost a single `!==` and nothing else — no `items()`,
 * no serialization, no bridge hop.
 */
export function refreshFormatMenu(token: object): void {
  if (owner?.token !== token) return
  emit()
}

function emit(): void {
  // The entire browser-side cost of this feature is this line.
  if (!publish) return
  // Both literals below list the keys in the same order, which is what lets the
  // publisher dedupe with a plain string compare rather than a deep equality.
  publish(
    owner && owner.active()
      ? { surface: owner.surface, items: owner.items() }
      : { surface: null, items: [] },
  )
}

/**
 * Entry point for the native `format` command.
 *
 * Every reachable failure is a guard rather than an exception, because there is
 * nowhere to report one: `WebShell.send` runs the call in a detached `Task`,
 * and while its `catch` does log under `#if DEBUG`
 * (ios/OlApp/WebShell.swift:57-81), a throw on this side never reaches that
 * `catch` at all — `onNativeCommand` is invoked through `callAsyncJavaScript`
 * only for the *other* direction. A tap arriving against a stale menu is an
 * ordinary state, not a bug — the cache lives in a `NativeBridge` that outlives
 * the page — so no owner, an inactive owner, a non-string key, and a key this
 * owner does not publish are all silent no-ops.
 *
 * `active()` is asked BEFORE `items()`, and it is the guard that stops a verb
 * writing into a title the user has already left. Nothing else here would:
 * `items()` is unconditional now, so the list cannot go stale, and freshness of
 * the *cache* is not the question — the owner may still hold the slot while
 * being blurred or in nav mode, which is exactly what `active` is for. It costs
 * no legitimate tap: §11 G0.4 measured that presenting the callout and tapping
 * a row produce zero focusout and zero window blur, so a real tap always finds
 * `active()` true.
 *
 * Validated against the OWNER's published list rather than a module-level one.
 * The title publishes five keys; Stage 3's body will publish three, and a
 * `clear` tapped from a stale title menu would otherwise index `undefined` in
 * the body's command table and throw inside a swallowed `Task`.
 */
export function runFormatIntent(key: unknown): void {
  const current = owner
  if (!current || typeof key !== "string") return
  if (!current.active()) return
  if (!current.items().some((item) => item.key === key)) return
  current.run(key as FormatKey)
  // Not load-bearing today and cheap enough to keep: the title's own
  // `dispatchTransaction` already refreshes after every write
  // (src/components/TitleEditor.tsx), so this compare almost always dedupes to
  // nothing. It is here so that `run` is not silently required to dispatch a
  // transaction in order to leave the cache consistent.
  emit()
}

/**
 * Test seam. Module state leaks between tests in a file — nothing in this
 * codebase calls `vi.resetModules` — so a suite touching the slot has to drain
 * it in `beforeEach`, the way titleViewRegistry.test.ts does.
 */
export function resetFormatIntent(): void {
  owner = null
  publish = null
}
