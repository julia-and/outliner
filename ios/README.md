# ol — native iOS shell

An experiment in the architecture Notion converged on: a **native shell around a
WebView editor**. The web app keeps the document model, the CRDT and the
editor. Native takes the chrome.

Nothing in `src/` changes. There is no Swift port of Yjs, Dexie Cloud or
Milkdown here, and deliberately so — see the cost breakdown at the bottom.

## Run it

```sh
npm run build          # from the repo root — `dist/` is bundled by reference
open ios/Ol.xcodeproj  # ⌘R
```

`dist/` is a folder reference, not a copy. Rebuilding the web app is all it
takes to update what the phone runs; there is no sync script to forget.

**Dev server mode:** enable the `OL_DEV_SERVER` environment variable in the
scheme (Product ▸ Scheme ▸ Edit Scheme ▸ Run ▸ Arguments). Point it at your
Mac's LAN IP for hot reload on a device, `http://localhost:5173` in the
simulator. Unset, the app serves the build over `ol://`.

**Safari inspector:** Develop ▸ *device* ▸ ol. Enabled in Debug builds only.

## What's here

| File | Role |
| --- | --- |
| `OlApp/RootView.swift` | Native nav bar + toolbar wrapping the WebView |
| `OlApp/WebShell.swift` | Owns the `WKWebView`; native→web calls; storage probe |
| `OlApp/OlWebView.swift` | The `WKWebView` subclass. Owns every edit-menu decision; iOS-only, so it is *not* on the `swiftc` line below |
| `OlApp/FormatMenu.swift` | The `setFormatMenu` payload and its decode. **Foundation only, never UIKit** — it is on the `swiftc` line below, and an import would drop it off that line without anything failing |
| `OlApp/NativeBridge.swift` | web→native message handler (`window.ol.call`) |
| `OlApp/BundledWebSchemeHandler.swift` | Serves `dist/` over `ol://` |
| `OlApp/WebSource.swift` | Bundled vs. dev-server switch |
| `Tests/main.swift` | Path resolution + traversal guard, and the `setFormatMenu` decode |

```sh
swiftc -o /tmp/ol-check ios/OlApp/BundledWebSchemeHandler.swift \
  ios/OlApp/FormatMenu.swift ios/Tests/main.swift && /tmp/ol-check
```

## The bridge

Web side lives in `src/native.ts` (transport) and `src/hooks/useNativeShell.ts`
(the wiring App uses). Both are inert in a browser — `window.ol` is injected by
the WebView, so in Chrome the Dexie query never runs and no handler registers.

| Direction | Message | Carries |
| --- | --- | --- |
| web → native | `ping` | — → `{ pong: true }` |
| web → native | `setOutlines` | `{ outlines: [{id, name}], activeId }` |
| web → native | `setFormatMenu` | `{ surface, items: [{key, title}] }` — what the selection callout should offer |
| native → web | `select-outline` | `{ id }` |
| native → web | `new-outline` | — |
| native → web | `format` | `{ key }` — a callout row was tapped |

The list is **pushed, not pulled**: Dexie already reports changes, so a pull
would mean building request plumbing on the Swift side to learn the same thing
later. Renames ride the same path — the live query refires and the native title
follows.

The edit menu is pushed for a harder reason: `buildMenu(with:)` is synchronous,
so UIKit gives the web side no chance to answer a question at presentation time
and the answer has to be sitting in `NativeBridge.formatMenu` before the callout
appears. Item titles ride the payload already translated, which is why this
feature does not widen the English-only gap below. `format` carries a *verb*,
never state — a cache that has gone stale can offer the wrong list, but the web
side re-resolves every key against the live editor before it writes.

The item list does **not** vary with the selection: the title publishes the same
five verbs at a caret as over a range. That is deliberate and it is the one part
of the contract worth knowing before reading either half — a list that varies
with the selection is a list the synchronous `buildMenu(with:)` can read stale,
and on iOS a verb missing from the callout is unreachable by any other route,
while a verb that is present and declines is one inert tap
(`DESIGN-native-edit-menu.md` §3, §6).

### The one piece of chrome moved so far

The outline switcher. Native renders it as a real nav-bar menu
(`OutlineMenu` in `RootView.swift`); picking an item sends `select-outline`
back and the web app changes documents. That is the whole outside-in pattern in
one feature — and the editor never moves.

The web app's own switcher is **still mounted**. Removing it would also remove
rename, delete, and import/export, which the native menu doesn't have yet.
Nothing regressed; the duplication is the point while comparing the two.

## What this proved

Run on iOS 26.5 simulator, bundled mode, origin `ol://app`:

- The app boots, renders and loads its fonts under a custom scheme. The
  build-time CSP (`default-src 'self'`) does not block a non-http origin.
- **IndexedDB works and persists.** Dexie created all 22 object stores,
  including `$outlines.content_updates` and `$nodeContents.content_updates` —
  y-dexie's Y.Doc update tables. Survives termination and relaunch: same
  inode, same birth time, 4 KB → 72 KB.
- Storage lives in `Library/WebKit/dev.ol.app/WebsiteData/` **inside the app
  container** — not shared with Safari, and not browser content, which is what
  Safari's 7-day eviction policy targets. The open question from the research
  looks answered on this path, though only a long-lived device install proves
  it against real storage pressure.
- `navigator.serviceWorker` is absent under a custom scheme, so `sw.js` never
  registers. Harmless — `src/main.tsx:9` already guards on it, and the bundle
  *is* the offline cache. The in-app update prompt is dead code here.

Tap **Storage** in the toolbar for the live numbers (`navigator.storage`
estimate, `persist()` result, IndexedDB database list).

Bridge, checked against the real Swift handler by pointing `OL_DEV_SERVER` at a
harness page that pushes a fake outline list on load:

- `ping` round-trips: `window.ol.call("ping")` resolves to `{ pong: true }`.
  The reply path (`WKScriptMessageHandlerWithReply` → Promise) works.
- `setOutlines` decodes, and the nav bar renders the name matching `activeId`.
- **Not verified end to end:** `select-outline` / `new-outline` need a tap,
  and `simctl` can't synthesize one. The web half of those is covered by
  `src/hooks/useNativeShell.test.tsx`; the Swift half is a `callAsyncJavaScript`
  call. Tap the menu once to close the loop.

Serving `text/*` without `charset=utf-8` came out of that harness run: the app's
`index.html` carries its own `<meta charset>`, but no bundle chunk does, so
every compiled lingui catalog was relying on WebKit guessing right. The scheme
handler now sets it.

## Tap checklist — the edit menu (G1, G2)

`OlWebView` removes WebKit's Format group from the selection callout and inserts
the web app's own verbs in its place. Nothing about that is reachable from a
check in this repo. `simctl` has no tap subcommand — a host-side `CGEvent`
driver *can* post real gestures at the Simulator window, which is how Stage 0
was measured, but nothing like it lives here — and the *presented* menu is not
the builder tree: WebKit strips items at presentation time, so a tree dump is
not evidence either (`DESIGN-native-edit-menu.md` §11). Run these by hand after
any change to `OlWebView.swift`, `FormatMenu.swift`, or the web half in
`src/formatIntent.ts` / `src/titleFormatOwner.ts`.

**G1 — the removal.**

- [ ] Select a word in an **outline title** → callout shows Cut/Copy/… and
      **no** `Format` entry, on page 1 or behind the `›`.
- [ ] Same in the **Crepe body**, and in the **template modal**.
- [ ] Long-press a **link** and an **image** → their normal menus, untouched.
- [ ] Long-press over **non-editable** chrome → untouched. (Measured in Stage 0
      against a presented menu, over `user-select: all` static text — not
      inferred, as an earlier note here said.)
- [ ] Typing, undo, and a second device's Yjs sync: unaffected.
- [ ] **VoiceOver** still reads the callout.
- [ ] While you are in there: does the callout's own **Undo** reach WebKit's
      `NSUndoManager` instead of the `Y.UndoManager`? Unexamined, plausibly the
      same bug class this feature exists to fix (§10.9). Record the answer here
      either way.

**G2 — the title verbs.** Two custom rows fit on the compact bar before the `›`
(one at a caret); the rest are one chevron tap away. That is measured, not a
bug.

- [ ] Range in an **outline title** → `Bold`, `Italic`, `Strikethrough`,
      `Inline code`, `Clear formatting`, in that order.
- [ ] `Bold` bolds **exactly** that word, as **one** undo step, and the note
      header updates at the same moment (both views bind one `Y.XmlFragment`).
- [ ] **Caret**, no selection → the same five verbs, in the same order.
      `Inline code` and `Clear formatting` are there and do nothing when
      tapped; that is the trade, not a bug (§6).
- [ ] A word inside a **bold row** → `Bold` un-bolds that word alone. (This is
      the `notBold` path; if the word stays bold, the row style repainted it.)
- [ ] The web app's floating **pill does not appear** over a title selection.
- [ ] **Escape** to nav mode → the callout offers no format verbs at all.
- [ ] **Template modal** and **Crepe body** → no custom verbs yet (Stage 3);
      the modal's own pill still works.
- [ ] Switch language, re-focus a title → the verbs come back translated. A
      locale change alone does not re-push; the next focus or edit does.
- [ ] A row that does nothing: check the Xcode console for
      `ol: send(format) failed:`. Debug builds log the one failure that is
      otherwise indistinguishable from an unwired item.

## Deliberately skipped

- No app icon or launch screen. Xcode's generated placeholder ships.
- Native menu strings are English-only. The web app runs lingui with real
  catalogs; the Swift side has no localization at all yet, so a Norwegian user
  gets a Norwegian app under an English nav bar.
- The native menu can switch and create. Rename, delete and import/export stay
  in the web switcher.
- No macOS target. `WebShell.swift` already has the `NSViewRepresentable`
  branch; a macOS target in the project file is the rest of it.
- No `WKNavigationDelegate`: external links open in the WebView instead of
  Safari, and there is no offline error state. Add both before anyone but you
  runs this.
- No native features yet — no share sheet, widgets, Shortcuts, Handoff. Those
  are the reason to do this at all, but the shell had to exist first.

## Why the editor stays web

Three layers would need porting for a truly native client, in ascending order
of pain:

1. **CRDT** — solved. `y-crdt/yswift` (stale, yrs 0.18), `siuying/SwiftYrs`
   (current, unproven), `yffi`, or `ygo` via gomobile. Wire-compatible either way.
2. **Sync** — Dexie Cloud has no non-JS client. You would reimplement y-dexie's
   update tables and the Dexie Cloud sync protocol in Swift, against a moving
   target you don't control.
3. **Editor** — the wall. `EditorView.tsx` stores documents as
   `doc.getXmlFragment("prosemirror")`; y-prosemirror encodes the entire
   ProseMirror document — nodes, marks, attributes, relative positions — into
   that tree. A native editor must reproduce the mapping exactly or the two
   clients silently fork the same document. Nothing in Swift does this.

Notion has 11 mobile engineers and 10M+ users per platform, and their editor is
still a WebView. This scaffold is the same bet, made earlier and cheaper.
