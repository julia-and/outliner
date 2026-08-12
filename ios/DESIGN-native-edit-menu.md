# Native iOS shell for `ol` — build document

Started as the edit-menu formatting design (§1–§11) and widened after the first
real-device drive (§12). The filename is unchanged on purpose: a dozen source
comments cite it by path.

**Where things stand.** Stage A, 1 and 2 are built; Stage 5 is built; §12
records what a device found and §13–§14 are what follows from it.

| | Stage | State |
| --- | --- | --- |
| A | `beforeinput` format guard | **merged** (PR #29) |
| 0 | UIKit edit-menu spike | **done** — §11 |
| 1 | Remove WebKit's Format group | **built**, unshipped |
| 2 | Title formatting from the callout | **built**, unshipped |
| 3 | Crepe body | not started |
| 4 | Palette / checkmarks | not started, gated on §11 G0.5 |
| 5 | Scroll & zoom | **built** — §12.1 |
| 6 | Keyboard accessory bar | designed — §13 |
| 7 | App bar → native chrome | designed — §14 |

`file:line` references in §1–§11 were read against the working tree at the time
each section was written; §12 onward against the tree on 2026-08-12.

---

## 1. Recommendation

Build this in two separable pieces, and **ship the first one whether or not you ever build the second**.

**Piece A — the correctness fix (web only, ~40 lines, no bridge).** The reason WebKit's Bold/Italic/Underline corrupt ProseMirror is that prosemirror-view's own `beforeinput` handler catches exactly one thing — Chrome-Android `deleteContentBackward` (`node_modules/prosemirror-view/src/input.ts:861-880`) — and `handleDOMEvents` is consulted *first* (`input.ts:84-88`, `:101-105`). A `handleDOMEvents.beforeinput` entry that intercepts `formatBold` / `formatItalic` / `formatUnderline`, calls `preventDefault()`, and routes to the real command closes the hole in **both** editors, in desktop Safari too, with no Swift, no bridge, no UIKit risk. It is the same defence `TitleEditor` already applies to Cmd+U by hand (`src/components/TitleEditor.tsx:439-442`). After Piece A, WebKit's free Format group is *correct*, and everything native becomes cosmetic.

**Piece B — the collision fix (the stated goal).** Piece A does not stop two web floating toolbars from drawing under the iOS callout. That is a real UX defect Piece A cannot touch. So: remove WebKit's Format group from a `WKWebView` **subclass** (a wrapper `UIView` provably does not work — §5), suppress the title pill on native, and serve four verbs from the callout. Intent-only, verbs-only: **no checkmarks, no colours, no highlight, no link, no `keepsMenuPresented`, no palette in v1.** Those are where every unverified UIKit assumption and every data-integrity risk lives, and dropping them removes the per-keystroke push channel, the mark-state payload, the `rowStyleOn` re-derivation over the wire, and the whole stale-cache race class.

Honest cost: Piece A is ~40 TS lines and worth it unconditionally. Piece B is ~200 TS lines and ~140 Swift lines, doubling nothing, and gated behind a spike that can kill it in an afternoon. The full "parity" shape (38 controls, descriptor protocol, swatch rendering, per-transaction state push) is **not** recommended — it triples the cost for state the compact iPhone edit menu may not even render.

---

## 2. Architecture

Two decisions everything follows from.

**D1 — the intercept, not the menu, is what fixes correctness.** `beforeinput` interception is unconditional (browser and native, both editors, both Crepe instances). It means every subsequent native step is allowed to fail silently without producing a corrupt document. This is what makes the staged plan safe.

**D2 — native sends a verb; the web app owns everything else.** One module-level slot (`src/formatIntent.ts`) holds a closure published by whichever ProseMirror view last took DOM focus. The closure captures the `EditorView`, the row's `rowStyleOn`, and the correct `UndoManager` — none of which ever crosses the bridge. `App` owns the single native command handler and holds no `EditorView` (`src/hooks/useNativeShell.ts:37-50`), so a module-level slot is the only way in; `titleViewRegistry` cannot serve (nodeId-keyed, only the active row may claim it, no undoManager, no rowStyleOn, and the note header is structurally barred — `src/titleViewRegistry.ts:11-14`, `src/components/OutlineRow.tsx:243-249`).

Corollary of D2: because the menu carries verbs and never state, a stale native cache can only pick the wrong *item list*, never perform the wrong *write*.

Two things the slot must distinguish, and this is where the earlier drafts got it wrong:

- **Ownership is sticky.** Released only by the next claimant or by teardown, identity-checked exactly like `unregisterTitleView(view)` (`src/titleViewRegistry.ts:39-43`) — StrictMode (`src/main.tsx:32`) runs publish→retract→publish, and the virtualizer tears rows down after the successor registered.
- **`active` is live.** Pushed false on blur and on nav-mode exit. Deriving `active` from "selection is non-empty" (as one draft did) means the callout offers Bold over a *static* row after Escape and formats the previous row's range. Escape does not blur and dispatches no transaction — `TitleEditor.tsx:652-679` changes mode through `view.setProps`, not a transaction — so the editable effect must emit explicitly.

Blur discrimination: `document.hasFocus()`. A blur while the document still has focus means focus moved elsewhere *in the page* → deactivate. A blur while the document lost focus means native UI took over → stay active. Correct in both directions regardless of what the callout actually does to focus.

---

## 3. Bridge contract

`window.ol.call` flattens as `Object.assign({ type }, payload || {})` (`ios/OlApp/WebShell.swift:53`) — **no payload key may be named `type`.** None below is.

| Dir | Message | Payload | Fires | Volume |
|---|---|---|---|---|
| web→native | `setFormatMenu` | `{ surface: "title" \| "body" \| null, items: [{key, title}] }` | Whenever the serialized payload changes. Sources: owner claim (focus), owner release (teardown), `active` flip (blur / nav-mode / focus), locale change. | A handful per row entry. **Zero for any selection change** — neither `surface` nor `items` moves while one owner stays live. |
| native→web | `format` | `{ key: "bold" \| "italic" \| "strikethrough" \| "code" \| "clear" }` | A `UIAction` tap. Fire-and-forget (`WebShell.swift:57-81`). | Per tap. |

**Changed during Stage 2, and recorded rather than rewritten.** The payload above used to carry a third field, `empty: bool`, and `items` used to vary with it — three verbs at a caret, five over a range, as §4.3/§4.4 below still show. Both are gone, together, and the reasoning is §6's last paragraph, which named this exact shape as the fallback before it became the decision. The short version: a selection-dependent *list* is the one thing §6's "verbs, not state" argument does not protect, because the list decides reachability rather than outcome, and on iOS the callout is the only formatting surface a title has. `empty` went with it because nothing ever read it — `buildMenu` gated on `!items.isEmpty` — and a field on the wire that no consumer reads is a claim that the distinction still matters.

Notes:

- **No `setSelection`, no marks payload, no `on`/checkmark field, no `seq`.** `on` is deferred to Stage 4 (§7) because `UIAction.state` is captured at build time and its rendering in the compact touch menu is unverified. A `seq` monotonic guard is actively wrong here: `NativeBridge` is a `@StateObject` constructed once (`ios/OlApp/RootView.swift:4-11`) and outlives every page reload, so a per-page counter would freeze the cache after the first dev-server reload. The handler has no `await` before its mutations (`ios/OlApp/NativeBridge.swift:54-96`), so messages cannot interleave — do not add one.
- **Dedupe, never a timer.** `buildMenu(with:)` is synchronous and reads a warm cache; a trailing debounce can resolve after the menu was built and a leading throttle drops the final state. An exact-payload string compare in the single publisher is the whole guard.
- **Do not reuse the pill's `dragging` gate** (`src/components/SelectionToolbar.tsx:373-395`). It suppresses until `pointerup`, and the iOS callout appears *on* pointerup.
- **`notifyNative`, not `void callNative`.** Swift rejects unknown types (`NativeBridge.swift:94`) and a bare `void callNative` leaves that rejection unhandled on the *web* side. The native side does log its own send failures under `#if DEBUG` (`WebShell.swift:57-81`) — see §10.8 — so this is about the web half only. Dev-server mode routinely runs a new bundle against an old binary (`ios/README.md:20-23`).

---

## 4. Web side

### 4.1 Files

**Created**

| Path | Contents | ~LOC |
|---|---|---|
| `src/editor/formatInputGuard.ts` | Piece A. `formatBeforeInputProps(run)` → a `handleDOMEvents` prop object. Shared by both surfaces. | 45 |
| `src/formatIntent.ts` | Piece B slot. `FormatKey`, `FormatOwner`, `setFormatPublisher`, `claimFormatOwner`, `releaseFormatOwner`, `refreshFormatMenu`, `runFormatIntent`. Imports nothing. | 75 |
| `src/titleFormatOwner.ts` | `makeTitleFormatOwner(view, getRowStyleOn, undoManager)`. Not in `titleCommands.ts` — that file's header promises "no React, no Yjs, no DOM" (`src/titleCommands.ts:1-11`) and this needs `Y.UndoManager` and lingui. | 90 |
| `src/formatIntent.test.ts`, `src/titleFormatOwner.test.ts` | §8. | — |

**Modified**

| Path | Change |
|---|---|
| `src/native.ts` | `+notifyNative` (fire-and-forget, catches). Identity-check the unregister at `:31-36`, which today clears the slot unconditionally. |
| `src/hooks/useNativeShell.ts` | New effect installing the deduped publisher behind `isNative()`; `case "format":` in the existing switch at `:39-48`, calling a module function so deps stay `[onCreate, onSelect]`. |
| `src/components/TitleEditor.tsx` | Add the beforeinput plugin to the `plugins` array at `:581-590`; build the owner in the mount effect; claim/deactivate from the existing `focus`/`blur` listeners at `:623-625`; `refreshFormatMenu(view)` after `bump()` at `:611`; `refreshFormatMenu(view)` at the end of the editable effect (`:652-679`); `releaseFormatOwner(mounted)` beside `unregisterTitleView(mounted)` at `:637`. |
| `src/components/SelectionToolbar.tsx` | One clause at the single early return `:397`. |
| `src/editor/crepeConfig.ts` | Export the shared beforeinput `$prose` plugin; add it plus `formatOwnerPlugin` to `crepe.editor.use([...])` at `:358-365`; Stage 3 guard in `buildToolbar` at `:224`. |
| `src/components/TemplateManager.tsx` | Add the beforeinput plugin to `crepe.editor.use([...])` at `:124`. **Nothing else** — see §4.5. |
| `ios/README.md` | File table, bridge table, "Deliberately skipped", plus a new "Tap checklist". |

### 4.2 Piece A — `src/editor/formatInputGuard.ts`

```ts
// Stops WebKit's editing commands from rewriting the DOM behind ProseMirror.
//
// prosemirror-view's own beforeinput handler catches exactly one thing —
// Chrome-Android deleteContentBackward (prosemirror-view/src/input.ts:861-880)
// — so formatBold/formatItalic/formatUnderline fall through to WebKit's
// editing command, mutate the DOM, and get re-parsed by DOMObserver. Bold and
// italic survive that by luck (both schemas parse <b>/<i>); underline is a
// silent no-op (no schema here has the mark); and un-bolding a word inside a
// bold ROW is unreachable through the DOM path at all, because `notBold` has
// an empty parseDOM (titleSchema.ts). The re-parse also skips the two-
// transaction split y-prosemirror needs for a same-count mark swap
// (titleCommands.ts:282-338), so the change can be invisible to Yjs.
//
// handleDOMEvents runs before ProseMirror's own handler and preventDefault
// cancels the editing command (input.ts:84-88, :101-105). This is the same
// defence TitleEditor already applies to Cmd+U by hand (TitleEditor.tsx:442),
// generalised to the sources a keymap cannot see: the iOS callout, the macOS
// Format menu, and hardware chords in the Crepe body.

export type FormatInputKey = "bold" | "italic" | "underline"

const INPUT_TYPES: Record<string, FormatInputKey> = {
  formatBold: "bold",
  formatItalic: "italic",
  formatUnderline: "underline",
}

/**
 * `run` returns true when it handled the key. Underline is expected to return
 * false everywhere — there is no underline mark in either schema — and it is
 * still swallowed, because letting WebKit inject a <u> that ProseMirror then
 * re-parses away is a visible flash and a stray attribute in the fragment.
 */
export function formatBeforeInputProps(run: (key: FormatInputKey) => boolean) {
  return {
    beforeinput: (_view: unknown, event: Event) => {
      const key = INPUT_TYPES[(event as InputEvent).inputType]
      if (!key) return false
      event.preventDefault()
      run(key)
      return true
    },
  }
}
```

Title wiring — a `Plugin` with `props: { handleDOMEvents: formatBeforeInputProps(...) }`, added to `plugins` at `TitleEditor.tsx:581`, whose `run` is `runTitleCommand(view, toggleTitleMark(key, handlersRef.current.rowStyleOn(key)))` for bold/italic and `false` for underline. Body wiring — the same, as a `$prose` plugin calling `ctx.get(commandsCtx).call(toggleStrongCommand.key)` / `toggleEmphasisCommand.key`.

### 4.3 Piece B — `src/formatIntent.ts`

```ts
// Where a format verb from the iOS edit menu finds the editor it belongs to.
//
// The callout is built by UIKit outside React and outside every ProseMirror
// view. App owns the single bridge handler (native.ts:31-36) and holds no
// EditorView, and there is no way to prop-drill into a virtualized row from
// there. So the editors publish.
//
// NOT titleViewRegistry: nodeId-keyed, only the active row may claim it, it
// carries neither undoManager nor rowStyleOn, and the note header is
// structurally barred — a second claimant satisfies OutlineRow's
// `!getTitleView(node.id)` destroy-check forever and strands the outline in
// insert mode with no editor (titleViewRegistry.ts:11-14, OutlineRow.tsx:247).
//
// Two separate concepts, and conflating them is the bug this file exists to
// avoid:
//   - ownership is STICKY, released only by the next claimant or by teardown.
//     Whether presenting a UIKit menu blurs the contenteditable is unverified,
//     and a blur-driven release would clear the owner in the same gesture that
//     is about to need it.
//   - `active` is LIVE. It is what stops the callout offering Bold over a
//     static row after Escape, or inside the template modal.

export type FormatKey = "bold" | "italic" | "strikethrough" | "code" | "clear"

export interface FormatMenuItem { key: FormatKey; title: string }

export interface FormatOwner {
  /** Identity for the checked release. The EditorView serves. */
  token: object
  surface: "title" | "body"
  /** Alive, focused (or the whole document lost focus), and editable. */
  active: () => boolean
  /** Caret vs range — the only per-selection bit that crosses the bridge. */
  empty: () => boolean
  items: () => FormatMenuItem[]
  run: (key: FormatKey) => void
}

let owner: FormatOwner | null = null
let publish: ((body: Record<string, unknown>) => void) | null = null

/** Installed by useNativeShell, only when isNative(). Null in a browser. */
export function setFormatPublisher(
  fn: ((body: Record<string, unknown>) => void) | null,
): void {
  publish = fn
  emit()
}

export function claimFormatOwner(next: FormatOwner): void {
  owner = next
  emit()
}

/** Identity-checked, like unregisterTitleView (titleViewRegistry.ts:39-43). */
export function releaseFormatOwner(token: object): void {
  if (owner?.token !== token) return
  owner = null
  emit()
}

/** No-ops unless `token` still owns the slot — an unowned view's keystrokes
 *  must not cost an items() call, let alone an IPC hop. */
export function refreshFormatMenu(token: object): void {
  if (owner?.token !== token) return
  emit()
}

function emit(): void {
  // The entire browser-side cost of this feature is this line.
  if (!publish) return
  const live = owner?.active() === true
  publish(
    live
      ? { surface: owner!.surface, empty: owner!.empty(), items: owner!.items() }
      : { surface: null, empty: true, items: [] },
  )
}

/**
 * Entry point for the native `format` command. Never throws: the tap can
 * arrive after the virtualizer unmounted the row, and WebShell.send has no
 * error channel to hand it back to (WebShell.swift:44-55).
 *
 * Validated against the OWNER's key list, not a global one: the title
 * publishes five keys and the body three, so an unvalidated key would index
 * undefined in the body's command table and throw into a swallowed Task.
 */
export function runFormatIntent(key: unknown): void {
  if (!owner || typeof key !== "string") return
  if (!owner.items().some((i) => i.key === key)) return
  owner.run(key as FormatKey)
  emit()
}

/** Test seam. */
export function resetFormatIntent(): void { owner = null; publish = null }
```

### 4.4 `src/titleFormatOwner.ts` — the load-bearing adapter

```ts
/**
 * Re-establish the range the menu was built over, but only when the live
 * selection has plainly lost it.
 *
 * The web pill can hold the selection with preventDefault on mousedown
 * (SelectionToolbar.tsx:60-68); a UIKit menu gives no such lever. But a bare
 * blur dispatches no transaction and does not move EditorState.selection, so
 * the range is probably intact. Restoring unconditionally would be worse than
 * useless: it would overwrite a legitimately-changed selection.
 *
 * TextSelection.between, not .create: `create` does not validate, and the
 * title's single-block schema has no valid text position at 0 or at
 * content.size — wholeTitleState documents 1 and content.size - 1
 * (titleCommands.ts:265-267). `between` snaps to the nearest valid textblock
 * positions and is correct for the multi-block body too.
 */
function restoreIfCollapsed(view: EditorView, from: number, to: number): void {
  if (view.state.selection.from !== view.state.selection.to) return
  if (from === to) return
  const doc = view.state.doc
  const clamp = (n: number) => Math.min(Math.max(n, 0), doc.content.size)
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.between(doc.resolve(clamp(from)), doc.resolve(clamp(to))),
    ),
  )
}

export function makeTitleFormatOwner(
  view: EditorView,
  // A getter, not a value: TitleEditor keeps handlers in a mutable ref
  // (TitleEditor.tsx:544) because the object identity churns every render, and
  // a captured stale copy would report the wrong row style.
  getRowStyleOn: () => ((key: TitleToggleKey) => boolean) | undefined,
  undoManager: Y.UndoManager | undefined,
): FormatOwner {
  let range: [number, number] = [0, 0]
  const rowOn = (key: TitleToggleKey) => getRowStyleOn()?.(key) === true

  return {
    token: view,
    surface: "title",

    active: () => {
      if (view.isDestroyed) return false
      // Nav mode: a read-only title must not offer format verbs.
      if (!view.editable) return false
      // A blur while the DOCUMENT still has focus means focus moved elsewhere
      // in the page. A blur while the document lost focus means native UI took
      // over — which is exactly what presenting the callout may do.
      return view.hasFocus() || !document.hasFocus()
    },

    empty: () => {
      const { empty, from, to } = view.state.selection
      range = [from, to]
      return empty || view.state.doc.textBetween(from, to) === ""
    },

    items: () => {
      const caret = view.state.selection.empty
      const L = labels() // cached on i18n.locale
      const keys: FormatKey[] = ["bold", "italic", "strikethrough"]
      // code and clear are range-only, matching FormatPanel's disablement:
      // clearTitleMarksInSelection returns false on a collapsed caret
      // (titleCommands.ts:220), and `code` has no row-level form. Omitted
      // rather than greyed — the compact edit menu is short and a dead item
      // costs more than a missing one.
      if (!caret) keys.push("code", "clear")
      return keys.map((key) => ({ key, title: L[key] }))
    },

    run: (key) => {
      if (view.isDestroyed) return
      restoreIfCollapsed(view, range[0], range[1])
      // Its own undo step, as the pill's actions are (SelectionToolbar.tsx:259).
      // A no-op in the note header, which is passed no undoManager
      // (EditorView.tsx:405-410) — same as its Cmd+B already. Stated decision,
      // not an accident: threading one in is NOT inert, it would install a
      // second titleUndoPlugin on the shared manager and make the header claim
      // Cmd+Z, which it does not today.
      undoManager?.stopCapturing()
      runTitleCommand(
        view,
        key === "clear"
          ? clearTitleMarksInSelection()
          // rowStyleOn is load-bearing: turning bold OFF inside a bold row
          // writes `notBold` rather than removing a mark that is not there
          // (titleCommands.ts:146-171).
          : toggleTitleMark(key as TitleToggleKey, rowOn(key as TitleToggleKey)),
      )
      // Deliberately NOT view.focus(). It runs selectionToDOM, which would
      // write state.selection back over whatever the callout left, and it
      // arrives outside a user gesture so it cannot re-present the keyboard
      // anyway. Revisit only if the spike shows focus is actually lost.
    },
  }
}
```

`TitleEditor` wiring, inside the mount effect (replacing `:623`):

```ts
    const formatOwner = makeTitleFormatOwner(
      view, () => handlersRef.current?.rowStyleOn, undoManager)
    const onFocusChange = (e: FocusEvent) => {
      bump()
      if (e.type === "focus") claimFormatOwner(formatOwner)
      else refreshFormatMenu(view)  // publishes active:false via active()
    }
```
plus `refreshFormatMenu(view)` after the unconditional `bump()` at `:611`, `refreshFormatMenu(localViewRef.current)` at the end of the editable effect (`:679` — nav-mode exit dispatches no transaction and fires no blur), and `releaseFormatOwner(mounted)` beside `:637`.

Both title editors get this from one edit, header included.

### 4.5 Suppression, and what is deliberately *not* suppressed

- **Title pill** — one clause at `SelectionToolbar.tsx:397`: `if (!view || view.isDestroyed || suppressed || dragging || isNative()) return null`. After all hooks (`:373-395`), so no Rules-of-Hooks violation, and no prop threading through `TitleEditor` or its two call sites.
- **Crepe body pill** — Stage 3 only, and **shrunk, not hidden**: `builder.getGroup("formatting").clear()` at the top of `buildToolbar` (`crepeConfig.ts:224`), guarded by `isNative()` and wrapped in try/catch (`getGroup` throws on a missing key — `group-builder.ts:58-61`). That drops bold/italic/strikethrough and keeps `code`, latex, link and the app's six highlight swatches + eraser, which have no native home. **Never** `features: { [CrepeFeature.Toolbar]: false }` and never a CSS hide of `.milkdown-toolbar`: both take link, latex and highlight with them, and the slash menu has no link item.
- **`TemplateManager`'s second Crepe (`TemplateManager.tsx:52`) is untouched** except for the beforeinput plugin. It is built inline, not through `buildCrepeEditor`, so it registers no owner and `surface` stays null there — the callout stays plain and its own full pill keeps working. This is the correct outcome, but it only holds because Format-group removal is unconditional (§5) and Piece A is installed there.

### 4.6 Browser builds

Four independent gates, all verified against the real code:

1. `window.ol` is absent, so `isNative()` is false (`native.ts:21`), `callNative` resolves `undefined` (`:24-25`), and `setNativeCommandHandler` returns early (`:34`).
2. The publisher effect returns before `setFormatPublisher` when `!isNative()`, matching the established rule that `isNative()` gates the *subscription* (`useNativeShell.ts:24-27, 37-38`). `emit()` is `if (!publish) return` — it never calls `owner.items()`.
3. `runFormatIntent` is reachable only from the `format` case of the handler, registered only when `isNative()`.
4. The pill's `isNative()` clause and Stage 3's `getGroup(...).clear()` guard are both false.

Total browser cost: one object allocation per focus change, one null check per transaction. The owner registration itself is deliberately **not** gated — one code path, and it is what lets jsdom exercise the real routing without faking a shell.

Piece A runs everywhere by design. That is the point.

---

## 5. Native side

### 5.1 Responder chain — the one thing the original proposal got wrong

**The `buildMenu(with:)` override must live on a `WKWebView` subclass, not on a wrapper `UIView`.** UIKit's `UIMenuSystem.context` chain walk stops at the first responder whose `buildMenu` increases the builder's change count, and `-[WKWebView buildMenuWithBuilder:]` inserts its own items (Copy Link with Highlight, App Highlights, Remove Background). Measured on the iOS 26.5 simulator with a throwaway probe: a passive subclass let the chain reach `ProbeWebView → WrapperView → VC → AppDelegate`; the moment the subclass called `remove(menu:)`, the chain was the subclass alone. A wrapper would fire on some selections and silently not on others.

**Corollary, and it goes in the file's doc comment:** once `OlWebView.buildMenu` mutates the builder, nothing above it in the chain is ever asked again. All future menu work in this app funnels through that override. Nothing above it overrides `buildMenu` today.

Because the subclass replaces `WKWebView` at `WebShell.swift:26`, **`WebViewContainer` and `RootView` are unchanged** — no re-parenting, so `.ignoresSafeArea(edges: .bottom)` (`RootView.swift:17`) and keyboard/safe-area behaviour are untouched.

### 5.2 Files

| Path | Change | pbxproj? |
|---|---|---|
| `ios/OlApp/FormatMenu.swift` | **New. Foundation only.** `FormatMenu` struct + `decodeFormatMenu(_: [String: Any]) -> FormatMenu?`. Named on the README's `swiftc` line; must never import UIKit, or the shell's only automated check stops covering it. Same idiom as `BundledWebSchemeHandler.resolve` being left non-private (`BundledWebSchemeHandler.swift:53`). | No |
| `ios/OlApp/OlWebView.swift` | **New.** `#if canImport(UIKit)` `WKWebView` subclass + `#else` factory. | No |
| `ios/OlApp/WebShell.swift` | `:26` constructs the subclass via a factory (the file's single platform seam is at `:88`, so add a small `#if` factory beside it and note the second seam in the README); wire `onFormat → send("format", ["key": key])`. | No |
| `ios/OlApp/NativeBridge.swift` | `private(set) var formatMenu: FormatMenu = .inactive` (**plain, not `@Published`** — `OutlineMenu` holds the bridge as `@ObservedObject` at `RootView.swift:56` and would re-render the nav bar on every focus change) + `case "setFormatMenu"`. | No |
| `ios/Tests/main.swift` | `decodeFormatMenu` asserts. | No |

**No `project.pbxproj` edit is needed.** `OlApp` is a `PBXFileSystemSynchronizedRootGroup` (`project.pbxproj:19-21`) listed in `fileSystemSynchronizedGroups` (`:67-69`), and `PBXSourcesBuildPhase.files` is empty (`:120-128`).

### 5.3 `buildMenu` sketch

```swift
final class OlWebView: WKWebView {
    weak var bridge: NativeBridge?
    var onFormat: ((String) -> Void)?

    override func buildMenu(with builder: UIMenuBuilder) {
        // super FIRST: WebKit inserts its own items here.
        super.buildMenu(with: builder)

        // UIMenuSystem has only mainSystem and contextSystem, so this also
        // covers the long-press context menu. Removing .format for .main took
        // Format out of every UITextView in apps that tried it unguarded.
        guard builder.system == .context else { return }

        // Removal is UNCONDITIONAL on rich-editability, and deliberately not
        // gated on the pushed cache. The cache arrives asynchronously; WebKit's
        // own answer cannot be stale, and gating removal on an async push would
        // leave the broken commands in place on exactly the presentations where
        // we contribute nothing.
        guard super.canPerformAction(#selector(UIResponder.toggleBoldface(_:)),
                                     withSender: nil) else { return }
        builder.remove(menu: .format)

        // Insertion IS gated on the cache. No owner (nav mode, the template
        // modal, a code-block NodeSelection) means no custom group.
        let menu = bridge?.formatMenu ?? .inactive
        guard menu.surface != nil, !menu.items.isEmpty else { return }

        builder.insertSibling(
            UIMenu(title: "",
                   identifier: UIMenu.Identifier("ol.format"),
                   options: .displayInline,
                   children: menu.items.map { item in
                       UIAction(title: item.title,
                                identifier: .init("ol.format.\(item.key)")) {
                           [weak self] _ in self?.onFormat?(item.key)
                       }
                   }),
            afterMenu: .standardEdit)
    }
}
```

Every element carries a unique identifier — a duplicated `UIAction` anywhere in the tree silently drops its containing menu.

### 5.4 What is verified vs assumed

**Verified** (probe on iOS 26.5 simulator + SDK headers + WebKit source):
- The callout is built through `UIMenuSystem.context`; `buildMenu(with:)` is consulted.
- The chain walk halts at the first mutating responder (disassembly + probe).
- `com.apple.menu.format` is the BIU group; `builder.remove(menu: .format)` removes it.
- Closure-based `UIAction`s survive into the tree and are what WebKit itself uses.
- `canPerformAction` on a `WKWebView` subclass is still in the validation path (`WKContentView` forwards to the web view).
- Deployment target 17.0 in both configs (`project.pbxproj:147, :168`), so `displayAsPalette` (17.0), `keepsMenuPresented` (16.0), `preferredElementSize` (16.0) need no guards. `replace(menu:with:)` is ios(26.0) — avoid.
- `WKUIDelegate`'s edit-menu hooks are animation-only; there is no content fallback.

**Assumed, and named as such:**
- ~~That the inline group **renders legibly** in the compact touch edit menu.~~ **Measured — see §11 G0.5.** Legible, but only two custom verbs ever fit on page 1; the rest are one `›` tap away.
- ~~That the DOM selection survives presentation and the tap.~~ **Measured — see §11 G0.4.** It survives completely; there is no blur at all.
- ~~That `canPerformAction` returning false closes the **hardware** Cmd+B/U path. **Probably false**.~~ **Measured, and the prediction was backwards — see §11 G0.6.** Returning false *does* suppress WebKit's editing command on iOS 26.5. Piece A still closes it for both surfaces regardless.
- Subclassing `WKWebView` is community-blessed, not documented, and this behaviour changed once already (iOS 18.2).

---

## 6. Selection state sync

The async push vs. synchronous `buildMenu` race is **designed out rather than mitigated**, in three moves:

1. **The menu carries verbs, not state.** `format {key:"bold"}` means "toggle bold", resolved web-side from live `EditorState` at intent time. A stale cache can pick the wrong *item list*; it can never produce a wrong write.
2. **What is cached changes rarely.** `{surface, items}` moves on a claim, a release and an `active` flip — not per keystroke and not per selection. The state that *would* have raced (per-selection mark sets) is not sent at all.
3. **Freshness where it matters is pulled, not pushed.** The gate that decides whether WebKit's broken Format group is removed is `super.canPerformAction(toggleBoldface:)` — WebKit's own `editorState.isContentRichlyEditable`, read synchronously, never stale. Only the *custom group's contents* depend on the cache.

Degradation is always "missing", never "wrong": a stale-null cache means the plain callout, and the next focus repairs it.

**What shipped, and the sentence this paragraph used to be.** It read: *"If the spike shows the cache is routinely cold at presentation, the fallback is one line: make `items()` unconditional (always five verbs) and drop `empty` from the payload entirely — then the only push left is claim/release."* That is now the built shape, and it was taken for a stronger reason than the one that named it.

Move 1 above protects the *outcome* of a tap and says nothing about the *list*. The list decides reachability, and reachability has no second chance on this platform: the web pill is suppressed on native (`SelectionToolbar.tsx:417`) and iOS has no FormatPanel, so a verb absent from the callout is absent from the product — there is no menu, chord or panel the user could reach it by. The failure is silent in both directions: nothing logs, and the user cannot tell a verb that is missing from a verb that does not exist. Against that, the cost of the unconditional list is two rows at a caret that decline — `clear` is `clearTitleMarksInSelection` returning false (`titleCommands.ts:221`), `code` has no row-level form — i.e. one tap that visibly does nothing, and the compact bar shows at most one custom verb at a caret anyway (§11 G0.5), so the inert rows live behind the chevron. An inert row is legible; an unreachable verb is not.

`empty` is dropped with it rather than kept "for the native side that might want it": no consumer ever read it (`buildMenu` gates on `!items.isEmpty`), and with the list no longer varying there is nothing left for it to disambiguate. The collapse in push volume — claim/release/`active`-flip only, nothing at all for a selection change — is a consequence, not the motive.

---

## 7. Staging plan

Every stage ships something and fails backwards without a contract change.

### Stage A — Piece A. Web only. Merge unconditionally.
`formatInputGuard.ts` + wiring in `TitleEditor.tsx:581`, `crepeConfig.ts:358`, `TemplateManager.tsx:124`. Covered by jsdom tests. **No gate** — this is a bug fix with no UIKit dependency, and it makes every later stage optional.

### Stage 0 — UIKit spike. Throwaway branch, nothing merged.
`OlWebView` with a `#if DEBUG` `buildMenu` that logs `builder.system` + the full identifier tree, removes `.format`, and inserts five hardcoded titled actions. Each handler `evaluateJavaScript`s `window.getSelection().toString()` + `document.activeElement.className` + `document.hasFocus()`.

| Gate | Question | Fail → |
|---|---|---|
| G0.1 | Does our `buildMenu` run for the callout in *this* app? | **F1** |
| G0.2 | Is Format gone from the *presented* menu (not just the tree)? | **F2** |
| G0.3 | Do our items appear, and does tapping one fire? | **F1** |
| G0.4 | Does the DOM selection survive to the handler? What does `document.hasFocus()` report? | keep `restoreIfCollapsed`; if the *range* is also wrong, → **F3** |
| G0.5 | Do 5 inline titled items render legibly next to Cut/Copy/Paste/Look Up/Share on an iPhone? | trim to 3 verbs |
| G0.6 | Hardware Cmd+U in the Crepe body with `canPerformAction` false — does anything happen? | expected: nothing, because Stage A already claimed it. Records the answer. |

### Stage 1 — subtraction only. ~50 Swift lines, zero web change.
`OlWebView` with `super` → `guard system == .context` → `guard canPerformAction(toggleBoldface:)` → `remove(menu: .format)`. No cache, no messages, no items. `WebShell` constructs it.

Independently valuable and independently revertable: the callout loses three commands that Stage A already neutered. Both web toolbars still work.

**G1:** callout shows Cut/Copy/Paste/… with no Format entry in a title, in the body, and in the template modal; long-press on a link/image still shows its normal menu; typing, undo and Yjs sync unaffected; VoiceOver still reads the callout.

### Stage 2 — titles.
`formatIntent.ts`, `titleFormatOwner.ts`, `TitleEditor` wiring, `notifyNative`, publisher + `case "format"`, pill suppression, `FormatMenu.swift`, items in `buildMenu`. Inline titled actions only.

**G2:** select a word in an outline title → Bold/Italic/Strikethrough/Inline code/Clear appear; Bold bolds exactly that word; it is **one** undo step; the note header updates simultaneously (same fragment); the web pill does not appear; a caret callout offers the **same five** (`Inline code` and `Clear formatting` are inert there — see §3's change note and §6); a bold *row* → tapping Bold un-bolds that word alone (`notBold`); Escape to nav mode → callout offers nothing; the template modal → callout offers nothing and its own pill still works.

### Stage 3 — body.
`formatOwnerPlugin` (`$prose`, mirroring `selectionCountPlugin` at `crepeConfig.ts:335-356`), three keys, `yUndoPluginKey.getState(view.state)?.undoManager?.stopCapturing()`, `getGroup("formatting").clear()` on native.

**G3:** same as G2 in the body; highlight/link/latex/code still reachable from the shrunken pill; a CodeMirror code-block selection produces no custom group.

### Stage 4 — cosmetics. Only if G0.5 was green *and* a follow-up tap test shows `.on` renders.
`.displayAsPalette` + SF Symbols + `UIAction.state` + `keepsMenuPresented`, driven by an `on: bool` field added to the item payload. Zero contract break; revert to Stage 2/3 at any time. **Budget for the callout dismissing after each toggle regardless** — applying a mark changes glyph metrics, and WebKit tears the callout down on a `VisuallyDistinct` selection change.

> **Stages 5–7 are not in this plan.** They came out of the first device drive
> and are staged separately: §12.1 (scroll & zoom, built), §13 (keyboard
> accessory bar), §14 (app bar → native chrome). None of them blocks Stage 3 or
> Stage 4, and §13 and §14 do not block each other.

### Fallbacks
- **F1 — `buildMenu` unreachable.** Insertion dies; Stage 1's removal survives independently. Solve the collision from the other end: `webView(_:willPresentEditMenuWithAnimator:)` / `willDismiss…` (public WKUIDelegate, animation-only but they *do* report presentation) → native→web `edit-menu {presented}` → web toolbars hide while the callout is up. ~20 lines each side, no menu-content control needed.
- **F2 — items insertable, Format not removable.** Offer only Strikethrough / Inline code / Clear (no WebKit equivalent, so no duplicates). Stage A already made WebKit's B/I harmless.
- **F3 — the range is untrustworthy at intent time.** `run` no-ops rather than formatting the wrong text.
- **F4 — `contenteditable="plaintext-only"`.** Named only so nobody rediscovers it as "simple": it kills Format validation with no native code, but prosemirror-view writes `contenteditable` from `computeDocDeco` and refuses to let the `attributes` prop override it, so every nav↔insert flip undoes it. Needs a `MutationObserver`, and it changes paste semantics. Bad fit for the body.

---

## 8. Test plan

### vitest / jsdom
- **`src/editor/formatInputGuard.test.ts`** — dispatch a real `InputEvent("beforeinput", {inputType:"formatBold", cancelable:true})` at a mounted title view: the bold mark lands, `defaultPrevented` is true. `formatUnderline` → prevented, nothing written. Unrelated inputTypes untouched.
- **`src/formatIntent.test.ts`** — claim A → claim B → release A ⇒ B still owns (the single most valuable test; the failure is dev-only via StrictMode). `runFormatIntent` with no owner, with an unknown key, and with a key the owner does not publish ⇒ no throw, no call. No publisher ⇒ `items()` never invoked (spy) — the browser-no-op assertion made concrete. `refreshFormatMenu(otherToken)` publishes nothing.
- **`src/titleFormatOwner.test.ts`** — real `EditorView` over a real `Y.XmlFragment`, following `TitleEditor.test.tsx:29-40`. `items()` omits `code`/`clear` at a caret. `run("bold")` inside a bold row writes `notBold`, asserted via `attributesOfMarks`. `restoreIfCollapsed`: publish over a range, collapse the selection elsewhere, `run("bold")` ⇒ the *published* range is bold. `run` after `destroy()` returns. `active()` false when `view.editable` is false.
- **`src/components/TitleEditor.test.tsx`** — two views over one fragment (the file already does this at `:423-443`). Focusing the header claims; focusing the row re-claims; unmounting the row does not clear the header's claim. Must use `renderWithI18n` (`src/testUtils.tsx:11-21`).
- **`src/hooks/useNativeShell.test.tsx`** — extend `installShell()`. A claim pushes one `setFormatMenu`; two identical states push once; `sendCommand({type:"format", key:"bold"})` reaches `runFormatIntent`; browser render pushes nothing and registers no handler.
- **`SelectionToolbar`** — with `window.ol = { native: true }` the pill does not render over a live selection; without it, it does.

### Swift (host macOS, no simulator)
```sh
swiftc -o /tmp/ol-check ios/OlApp/BundledWebSchemeHandler.swift \
                        ios/OlApp/FormatMenu.swift ios/Tests/main.swift && /tmp/ol-check
```
Round-trip a well-formed payload; a missing `surface` → inactive; an item missing `title` → dropped, siblings survive (matching the `compactMap` leniency at `NativeBridge.swift:47-51`); every generated identifier unique.

Write the "`FormatMenu.swift` must never import UIKit" rule into the README file table or the split erodes and the shell's only automated check silently stops covering this.

### Manual (simulator/device — `simctl` cannot synthesize a tap, `ios/README.md:99-102`)
Every G-gate above, as a scripted "Tap checklist" section in `ios/README.md`. Plus, once, while you have the simulator open: **does the callout's own Undo/Redo reach WebKit's `NSUndoManager` rather than the Y.UndoManager?** That is plausibly a second instance of the bug class this whole change exists to fix, and nobody has looked.

### Untestable anywhere
Palette/`.on` rendering, `keepsMenuPresented` survival, iPad presentation, and VoiceOver over the callout — all Stage 4 concerns, all hand-checked.

---

## 9. Explicitly not building

| Not building | Trigger that changes it |
|---|---|
| **Checkmarks / `UIAction.state`** | Stage 4, only after a tap test shows `.on` renders in the compact edit menu. It is captured at build time and cannot be refreshed while presented. |
| **`displayAsPalette`, `keepsMenuPresented`, SF Symbols** | Same gate. |
| **Colours, background, presets (32 controls)** | Every value is a `var(--color-*)` token (`src/utils/palette.ts:58-68`) that Swift cannot resolve, and `setTitleValueMarks` does **no** whitelist check (`titleCommands.ts:178-196`) — a bridge value would be its first untrusted caller, rendering live, syncing into the Y.Doc, then silently dropped by `normalize`. If ever built: name-not-token on the wire, gated through `isAllowedColor` (`palette.ts:175`) before a command is constructed. |
| **Body highlight colours** | Same, plus the mark carries an *attribute*, so `{key}` alone cannot express it. Stays in Crepe's pill, which Stage 3 keeps alive precisely for this. |
| **Link** | `toggleLinkCommand` opens Crepe's web link-edit tooltip — a floating web surface over the callout, i.e. the problem being removed. Needs a native link sheet first. |
| **Latex, `code` in the body** | Both live in Crepe's `"function"` group with link, and `GroupBuilder` has no per-item removal (`group-builder.ts:24-27`). Clearing it would take all three. |
| **`fontFamily`, icon/iconColor, row NodeStyle, recursive "Clear all", copy-as-Markdown** | FormatPanel surface, reaching the style layer through `applyStyle` — a different write path. Never in a selection callout. |
| **Underline mark in either schema** | Needs a markdown round-trip story (remark has no underline node) plus a `TITLE_MARK_NAMES` / Yjs delta-sanitizer migration. Removing WebKit's item is what makes today's silent no-op legible as an honest absence. |
| **`overWholeTitle` at a caret** | That combinator is documented as context-menu-only (`titleCommands.ts:229-241`). A caret Bold arms `storedMarks`, same as Cmd+B — intended. |
| **A `ping`-reply capability handshake** | If the spike shows `buildMenu` behaviour varies across iOS versions. ~10 lines: `{pong:true, formatMenu:true}` gating the pill suppression, so an old binary keeps the web toolbars. |
| **An `epoch` echoed in the `format` payload** | If G0.4 shows the callout can survive a focus change to a different editor. Today WebKit tears the callout down on a visually-distinct selection change, so the window does not exist. The per-owner key check in `runFormatIntent` already prevents the throw. |
| **`undoManager` for `NoteHeader`** | Not the "three inert lines" it looks like: `NoteHeader.tsx:25` already forwards the prop, so supplying it installs a second `titleUndoPlugin` on the shared manager, remounts the header view (it is a mount-effect dep at `TitleEditor.tsx:650`) and makes the header claim Cmd+Z. Separate change with its own tests. |
| **Threading `TemplateManager` into any of this** | Its Crepe is built inline (`TemplateManager.tsx:52-123`), not through `buildCrepeEditor`. It gets Piece A and nothing else. Revisit if the modal ever gets native presentation. |
| **Fixing `useNativeShell.ts:29` empty-list suppression** | Pre-existing bug (deleting the last outline leaves a stale native menu) sitting in the same effect a reviewer will read. Separate commit. |
| **macOS / Catalyst** | `keepsMenuPresented` has no effect under Catalyst, and `WebShell.swift:94-99` already has the `NSViewRepresentable` branch waiting. |

---

## 10. Open risks, ranked

1. ~~**The inline group renders badly in the compact iPhone edit menu.**~~ **Resolved by §11 G0.5, partially.** It renders legibly. The residual risk is different from the one predicted: the compact bar holds exactly five slots plus a chevron, WebKit takes three, so at most **two** custom verbs are ever on page 1 regardless of how many are published — and at a caret, only one. Trimming the list does not help. Decide the first two verbs deliberately; the rest are one tap away.
2. **`WKWebView` subclassing is undocumented and the chain-walk rule came from disassembly.** It changed once already (iOS 18.2). *Resolves:* G0.1–G0.3 now; long-term, nothing. *Contained by:* Stage A means a regression costs the *menu*, never the document; Stage 1 and Stage 2 fail independently; F1 is a public-API fallback.
3. ~~**Presenting the callout collapses the DOM selection.**~~ **Resolved by §11 G0.4 — it does not.** Zero focusout, zero window blur, `document.hasFocus()` stays true, selection byte-identical at build time and at intent time. `restoreIfCollapsed` is now optional insurance rather than load-bearing, and §4.3/§4.4's `document.hasFocus()` blur-discrimination rationale is void: there is no blur to discriminate. Rewrite both comments before implementing Stage 2.
4. **`document.hasFocus()` does not discriminate a UIKit menu from an in-page focus move.** The `active` flag depends on it. *Resolves:* G0.4 logs it. *If wrong:* fall back to a short grace window on blur, or drop the blur-driven deactivation and accept a stale menu until the next focus.
5. ~~**`canPerformAction` returning false does not close the hardware Cmd+B/U path.**~~ **Resolved by §11 G0.6 — the opposite is true.** With it forced false, the raw keydown still reaches the page but no `beforeinput formatBold` fires and the DOM is unchanged. Stage A's guard remains the load-bearing fix (it covers desktop and every non-WKWebView case); this now also works natively, on iOS 26.5.
6. **Stage 3's `getGroup("formatting")` is read once at Crepe construction** (`useEditor(..., [])`, `EditorView.tsx:196`), keyed on `${activeId}-${i18n.locale}`. Reading `isNative()` (synchronous, constant for the page) rather than any async signal is what makes this safe — and the try/catch is what stops a Crepe upgrade renaming the group from failing editor construction on native only. *Resolves:* a Crepe version bump; re-check `toolbar/config.ts:48`.
7. **Localization.** Item titles ride the `setFormatMenu` payload already translated by lingui, so this feature does **not** widen the English-only gap `ios/README.md:112-114` records for the nav bar. But if Stage 4 ever hardcodes a Swift string, it does. *Resolves:* keep titles on the wire.
8. ~~**`WebShell.send` swallows every error with `try?`**, so a `format` that never reaches the page looks like a dead menu item.~~ **Done.** `send` is a `do`/`catch` with a `#if DEBUG print("ol: send(\(type)) failed: …")` (`WebShell.swift:57-81`) — the mitigation this row asked for, landed while bringing Stage 2 up. It is still fire-and-forget: there is no caller to report to and the web side treats a command that never lands as an ordinary state. Any comment claiming a `try?` or "no error channel" is describing the pre-Stage-2 file.
9. **The callout's own Undo/Redo may bypass Yjs.** Unexamined, plausibly the same bug class this feature fixes. *Resolves:* one look during the G1 tap; record the answer in the README whether or not it is acted on.

---

## 11. Stage 0 results — measured on iOS 26.5 simulator

Run 2026-08-11 against a throwaway probe app (a `WKWebView` subclass overriding
`buildMenu(with:)` over a page with a rich contenteditable, a
`contenteditable="plaintext-only"`, a `<textarea>` and plain non-editable text).
Nothing from the probe is in this repo. **Verdict: go, with changes.**

Method note, because it changes what is testable here forever: `simctl` really
has no tap subcommand, but the Simulator is an ordinary Mac window, and
`CGEvent` posted to `.cghidEventTap` drives real gestures and — with real
`flagsChanged` transitions — hardware chords. `ios/README.md:99-102`'s "simctl
can't synthesize a tap" is true of `simctl` and false of the machine. The
`select-outline` / `new-outline` round trips it lists as unverifiable are
reachable this way.

| Gate | Result | What was measured |
| --- | --- | --- |
| G0.1 | **PASS** | A subclass `buildMenu(with:)` runs on every callout presentation. `builder.system == .context` in 26/26 builds; the main system never reached the web view, even with Cmd held. §5.1's chain-halt rule reproduced under real presentations: when the override mutates the builder, no responder above it is asked. |
| G0.2 | **PASS** | `builder.remove(menu: .format)` removes Format from the **presented** menu, proven by A/B screenshots of two launches over the same selection, not by a tree diff. |
| G0.3 | **PASS** | Five closure-based `UIAction`s in a `.displayInline` menu inserted with `insertSibling(afterMenu: .standardEdit)` appear and fire, from both the compact bar and the expanded list. Real HID input, not a synthetic builder. |
| G0.4 | **PASS** | Selection survives presentation *and* the tap, with **zero** focusout and zero window blur. `sel`, `activeElement` and `hasFocus` identical at build time and inside the handler. |
| G0.5 | **PARTIAL** | Legible, but the compact bar holds five slots plus a chevron and WebKit takes three (`Cut \| Copy \| Paste \| Bold \| Italic ›`; at a caret, `Paste \| Select \| Select All \| Bold ›`). Expanded, all five render fully. What we displace is `Replace…`, not Look Up/Share. |
| G0.6 | **PASS** | Forcing `canPerformAction(toggleBoldface:)` false suppresses WebKit's bold editing command: keydown still reaches the page, no `beforeinput formatBold`, DOM unchanged. **Opposite of the §5.4 prediction.** |
| guards | **PASS** | `super.canPerformAction(toggleBoldface:)` is true only in the rich contenteditable — false for plaintext-only, `<textarea>` and non-editable selections, in each of which the override returned early and WebKit's menu was presented untouched. All four legs read against a presented menu. (Recorded here as PARTIAL until this pass: the non-editable leg was thought unsynthesizable and inferred from the `false` reading alone. The F1 run had in fact selected `user-select: all` static text and a menu *was* presented over it — the log was there, the row had not been updated to match it.) |

Consequences beyond the crossed-out claims above:

- **The callout dismisses the moment a custom action fires** (`ACTION FIRED` →
  `willDismissEditMenu`, same gesture). Measured, not predicted. A multi-toggle
  palette is impossible without `keepsMenuPresented`.
- **`guard builder.system == .context` was never exercised** — zero main-system
  builds reached the web view in 26 presentations. Keep it as defensive code for
  iPad/Catalyst hardware-keyboard menus, but §5.3 should stop implying it is
  load-bearing on iPhone. Untested there, not proven necessary.
- **`canPerformAction(toggleBoldface:)` is queried 9–12 times per keypress while
  Command is held.** The §5.3 version (a `super` call and a comparison) is fine;
  anything expensive behind that override would not be.
- The builder tree keeps `com.apple.menu.format` in cases where the presented
  menu shows no Format row at all — WebKit strips it at presentation time. Direct
  proof that a tree diff is not evidence about the presented menu.

---

## 12. First device drive — 2026-08-12

Stages A/1/2 exercised on real hardware with the debugger attached. The edit
menu itself was judged to have potential; everything below is what the device
exposed that the simulator and the design had both missed. Two of the three are
not about the edit menu at all, which is why this document's scope widened here.

### 12.1 Scroll and zoom — **fixed, Stage 5**

Two distinct faults that read as one "the page is fighting me":

- **Focusing a form control zoomed the page and never zoomed back.** Not
  pinch-zoom misbehaving: WebKit magnifies any focused control whose computed
  font-size is under 16px. `.searchInput` is 13px
  (`src/components/OutlineView.module.css:24`) and the command palette's input
  is 15px (`src/components/CommandPalette.module.css:46`).
- **The page rubber-banded on top of the outline's own scroller.** `body` sets
  `min-height: 100vh` (`src/styles.css`), so the document is always at least
  viewport-tall and WebKit bounces it even with nothing overflowing. Two
  scrollers, outer one wins the gesture.

Shipped fix, three parts: an `html[data-native]` block in `src/styles.css`
raising **all** form controls to 16px (blunt on purpose — the next sub-16px
input would otherwise reintroduce it silently) and pinning the app to `100dvh`
with `overflow: hidden`; the attribute set from `isNative()` in `src/main.tsx`
before first paint, not in an effect, because one frame at browser geometry is a
visible jump on device; and `webView.scrollView.bounces = false` in
`WebShell.swift`. Both halves of the overscroll fix are needed — the CSS stops
the document overflowing, the Swift stops WebKit bouncing one that doesn't.

**Deliberately kept: pinch-zoom.** Removing the trigger, not the capability. No
`maximum-scale=1`. Revisit only if a later drive shows deliberate zoom is itself
a problem.

### 12.2 The keyboard gap is wider than indent/outdent

The reported symptom was that adding, indenting and outdenting are impossible.
The actual scope is larger, and worth stating plainly because it shapes §13:

**Nav mode is unreachable on a phone.** Every binding in `src/utils/shortcuts.ts`
assumes a hardware keyboard *and* that focus is not in a text field. On iOS you
are either typing (software keyboard up, so single letters are text) or looking
at the screen (no keyboard at all, so no key events exist). `i`, `e`, `f`, `c`,
`x`, `v`, Backspace and every arrow binding have no route.

What survives today: `Enter` → `node.add-sibling`. That is the whole set.

What is lost: indent/outdent (`Tab`), add child and add root (`Cmd+Enter`,
`Cmd+Shift+Enter`), move node (`Cmd+↑/↓`), delete, cut/copy/paste, undo/redo,
leave edit mode (`Escape`), and all of nav mode.

**Consequence accepted, not worked around:** on iOS the app becomes *always
editing*. Tap a row → keyboard and accessory bar. Dismiss the keyboard → nav
mode, which has no touch commands. Nav mode is the primary mode on desktop and
decorative on device. That is the agreed watering-down, not an oversight.

### 12.3 The app bar has to move

`SplitLayout.tsx:112-137` — outline switcher (already native), template manager,
dark-mode toggle, sync button, settings menu. Web chrome inside a native shell
reads wrong on device. §14.

---

## 13. Stage 6 — keyboard accessory bar

**Native, not web.** An earlier steer in this project said WKWebView had no
public hook for `inputAccessoryView`. That was wrong, and the correction changes
the design.

### 13.1 The seam, read from WebKit source

```objc
// WKContentViewInteraction.mm:4340 — the private first responder forwards out
- (UIView *)inputAccessoryView { return [_webView inputAccessoryView]; }

// WKWebView.mm:4369 — whose default asks back for the standard bar
- (UIView *)inputAccessoryView { return [_contentView inputAccessoryViewForWebView]; }

// WKContentViewInteraction.mm:4345 — WebKit's own Previous/Next/Done bar
- (UIView *)inputAccessoryViewForWebView {
    if (![self requiresAccessoryView]) return nil;
    return [_formInputSession customInputAccessoryView] ?: self.formAccessoryView;
}
```

`WKContentView` forwards to the `WKWebView`, so an override on `OlWebView`
intercepts the first hop. `UIResponder.inputAccessoryView` is public and
overridable — a Swift `override`, no swizzling, no private symbols. The
`ForWebView` suffix is WebKit's convention for precisely this: subclasses
override the public property and `super.inputAccessoryView` still returns the
default bar. Same shape as the `buildMenu` seam in §5.1, and it lands in the
same file.

Why this beats a web bar positioned with `VisualViewport`: keyboard tracking is
free, safe-area is free, it is correct when a hardware keyboard is attached
(bar floats, no keyboard), and it does not fight the `overflow: hidden` pin
Stage 5 just added. It appears only when web content has focus, which is exactly
when it is wanted.

The cost, stated honestly: every button is a bridge round trip rather than a
direct `dispatchOutlineKey` call, and enabled state has to be pushed and can go
stale.

### 13.2 Commands

Seven, and the list is not the desktop set — it is what a thumb needs.

| Button | Command | Note |
| --- | --- | --- |
| ⇤ | `node.outdent` | |
| ⇥ | `node.indent` | |
| ↑ | `node.move-up` | |
| ↓ | `node.move-down` | |
| + | `node.add-sibling` | `Enter` already works; the button is for discoverability |
| +→ | `node.add-child` | |
| 🗑 | `node.delete` | **Only** because the long-press menu was declined — this is the sole command surface, and delete cannot be the one basic function with no route |
| Done | dismiss keyboard | `Escape` has no key on iOS |

Undo/redo are deliberately absent: §10.9 records that WebKit's own undo may
bypass `Y.UndoManager` and nobody has looked. Adding an undo button before
resolving that would ship a second route into a known-unexamined bug.

### 13.3 Bridge contract

Same shape as `setFormatMenu` / `format`, and for the same reasons — verbs, not
state, so a stale cache picks a wrong *button list*, never a wrong write.

| Dir | Message | Payload |
| --- | --- | --- |
| web→native | `setOutlineBar` | `{ active: bool, items: [{ command, title, enabled }] }` |
| native→web | `outline-command` | `{ command: "node.indent" \| … }` |

`enabled` is presentational only. The web side re-checks on receipt: a tapped
command that is no longer legal declines, exactly as `runFormatIntent` validates
against the owner's own list. Call `reloadInputViews()` when the item list
changes while the keyboard is up.

### 13.4 Staging and gates

- **6a** — the override returning a static, wired-up bar. Proves the seam
  before any contract work. **Built and measured on the iOS 26.5 simulator:**

  | Gate | Result |
  | --- | --- |
  | G6a.1 — does WebKit ask for an accessory view over a plain `contenteditable`? | **PASS**, and this was the whole point of staging 6a. No amount of source reading answers it: the forwarding at `WKContentViewInteraction.mm:4340` proves the override is *consulted*, not that WebKit *requests* a bar for a non-form element. It does. |
  | G6a.2 — does it appear with a hardware keyboard and no software keyboard? | **PASS.** Docked at the bottom of the screen. This is the case the design predicted would work and is now measured. |
  | G6a.3 — do all eight buttons fit in portrait? | **PASS after a fix.** See below. |
  | G6a.4 — rotation, and disappearing on blur | **UNTESTED.** Left to the device drive. |

  **`UIToolbar` was the wrong container, measured twice.** Eight items with
  iOS 26's circular bar-button chrome want roughly 450pt; a 402pt portrait phone
  clips the leading button and the trailing one off the screen edges, and
  `UIToolbar` overflows rather than compressing. `sizeToFit()` made it worse by
  sizing to intrinsic content width, and `.flexibleWidth` could not help because
  the binding constraint was the content's width, not the bar's. Replaced with a
  `UIStackView` on `.fillEqually` inside a `UIInputView(.keyboard)`, which cannot
  overflow by construction at any item count or orientation. Verified: all eight
  render evenly spaced with nothing clipped.

  **Known cosmetic issue, unresolved.** With a hardware keyboard attached there
  is no keyboard behind the bar, and `UIInputView`'s translucent keyboard
  material composites over the page — the web app's status row reads through it.
  Harmless with a software keyboard up, which is the phone case. Fix if the
  device drive finds it ugly: an opaque background, or have the web viewport
  account for the bar's height.
### 13.5 Bar width, and what the footer does about it

Two constraints came out of looking at 6a on screen, both about the same 44pt
strip.

**Seven items, no Glass background, and the platform control.** This took four
passes on a device and the lesson is worth more than the layout.

`UIToolbar` was right from the start; eight items were not. Eight overflowed a
402pt portrait phone, so it became a `UIStackView` on `.fillEqually` inside a
`UIInputView` — which fixed the overflow and threw away everything else the
platform control had been providing. Safe-area growth over the home indicator,
iOS 26's button chrome, and glyph sizing each then had to be hand-rebuilt, and
each rebuild looked worse on a device than the toolbar had:

| Pass | Result on device |
| --- | --- |
| `UIToolbar`, 8 items | Leading and trailing items clipped off the screen edges |
| Stack, fixed 44pt frame | Glyphs sheared along the bottom by the corner radius — the frame sat inside the home-indicator strip |
| Stack, self-sizing via `intrinsicContentSize` | Vertically correct, but 17pt glyphs in 46pt slots read as shrunken |
| Stack, 22pt symbol configuration | Worse again |

Reverted to `UIToolbar` with no frame, no `sizeToFit`, no autoresizing mask, no
symbol configuration and no intrinsic content size — it already handles every
one of those, the way the rest of iOS does.

That leaves the real constraint, which was never the container. iOS 26 draws a
Glass background behind each bar button, claiming ~64pt: seven want ~450pt in a
402pt bar, the flexible spaces collapse, and the outer two run into the corner
radius. Measured at both eight items and seven. `hidesSharedBackground`
(iOS 26.0, guarded — the deployment target is 17.0) drops it, giving the compact
glyph row that keyboard accessory bars have had for years and that pre-26
renders anyway.

So the eighth item went and the chrome went, in that order, and both were the
right thing to lose. The dismiss glyph was the correct eighth to drop: tapping
outside the row blurs the title too, so it was the only command with a second
route. And no remaining command is worth less than a background.

**If seven still crowds a smaller phone**, the next move is the one deferred
earlier: make the row scroll horizontally. Against it — it hides commands behind
a gesture nobody is told about, on the app's only command surface — but it is
the only option that survives Stage 3 adding more.

**The word-count footer loses the fight and yields.** `.editor-footer` sits
exactly where the bar lands, and `UIInputView`'s translucent keyboard material
means the counts read straight through it. Hidden on native whenever anything
in the document has focus:

```css
html[data-native]:has(:focus) .editor-footer { display: none; }
```

No bridge message: the bar is present exactly when web content holds focus,
which is the same condition `:has(:focus)` already asks. Hidden rather than
removed, so the counts stay live and return the moment focus leaves. Finding
them a permanent home on a phone is open — the nav bar is the obvious candidate
once Stage 7 owns it.

**iPad is out of scope here.** More width makes the item count a non-issue, and
`inputAssistantItemForWebView` (WKContentViewInteraction.mm:4335) is a different
and probably better seam there — leading/trailing bar button groups in the
shortcut bar rather than a full accessory view. Revisit after Stage 7.

- **6b** — the bridge, the seven commands, the enabled state.
  **G6b:** each command does on device what its desktop binding does; indent at
  depth 0 declines rather than corrupting; delete removes the right row; Done
  dismisses without losing the caret position.

Fallback if the override does not hold on a future iOS: the `VisualViewport` web
bar. Strictly worse, still viable, and the command layer is unchanged either
way — only the presentation moves.

---

## 14. Stage 7 — app bar → native chrome

All four decided. Current source: `src/components/SplitLayout.tsx:112-137`.

| Web today | Native | Note |
| --- | --- | --- |
| Outline switcher | already native (`OutlineMenu`) | §"The one piece of chrome moved so far" in ios/README.md |
| Settings menu — direction, outline-only, locale | `•••` nav-bar menu | |
| Dark-mode toggle | native toggle in that menu | |
| Sync button | nav-bar indicator | App state, not document state — arguably belongs native more than the rest |
| Template manager | native sheet | Its Crepe editor stays web; only presentation moves |
| Keyboard shortcuts dialog | **dropped on native** | Meaningless without a hardware keyboard. Hidden, not ported. |

**Open problem, flagged not solved: localization.** `ios/README.md` already
records that native menu strings are English-only while the web app runs lingui
with real catalogs. A native *locale switcher* makes that gap absurd — the user
picks Norwegian from an English menu and the chrome stays English. Either the
Swift side gets a real localization story before this ships, or the locale
control stays in the web settings surface while everything else moves. Decide
before building §14, not during.

Once the web toolbar is empty on native, `SplitLayout`'s toolbar row should be
suppressed under `isNative()` the same way `SelectionToolbar` is — not deleted,
since the browser build still needs every one of these.
