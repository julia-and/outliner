// Path resolution + traversal guard for BundledWebSchemeHandler, and the
// `setFormatMenu` decode.
//
//   swiftc -o /tmp/ol-check ios/OlApp/BundledWebSchemeHandler.swift \
//     ios/OlApp/FormatMenu.swift ios/Tests/main.swift && /tmp/ol-check
//
// ponytail: a plain binary, not an XCTest target. Those two are the pieces with
// branching worth guarding and neither needs a simulator to run. Everything else
// in the shell touches UIKit or a live WebView, which is also the constraint
// that keeps `FormatMenu.swift` importing Foundation and nothing else — an
// import there would drop it off this line without failing anything.

import Foundation

let root = URL(fileURLWithPath: NSTemporaryDirectory())
    .appendingPathComponent("ol-scheme-check-\(getpid())")
let assets = root.appendingPathComponent("assets")
try! FileManager.default.createDirectory(at: assets, withIntermediateDirectories: true)
try! "<html>".write(to: root.appendingPathComponent("index.html"), atomically: true, encoding: .utf8)
try! "//".write(to: assets.appendingPathComponent("app.js"), atomically: true, encoding: .utf8)
try! "secret".write(
    to: root.deletingLastPathComponent().appendingPathComponent("outside.txt"),
    atomically: true, encoding: .utf8
)
defer { try? FileManager.default.removeItem(at: root) }

let handler = BundledWebSchemeHandler(root: root)
func resolved(_ url: String) -> String? {
    handler.resolve(URL(string: url)!)?.lastPathComponent
}

// Real files are served.
assert(resolved("ol://app/assets/app.js") == "app.js")
assert(resolved("ol://app/index.html") == "index.html")

// The origin root and client-side routes fall back to the SPA shell.
assert(resolved("ol://app/") == "index.html")
assert(resolved("ol://app/outline/abc123") == "index.html")

// A missing asset is a 404, not a silent shell — otherwise a bad script tag
// gets served HTML and fails somewhere far away.
assert(resolved("ol://app/assets/missing.js") == nil)

// Nothing escapes the bundle root.
assert(resolved("ol://app/../outside.txt") == nil)
assert(resolved("ol://app/assets/../../outside.txt") == nil)

print("ok — BundledWebSchemeHandler.resolve")

// MARK: - decodeFormatMenu
//
// Payloads are written the way `window.ol.call` delivers them: flattened, with
// `type` sitting alongside the fields rather than wrapping them
// (ios/OlApp/WebShell.swift:48-54), and a JS `null` written as `NSNull`. The
// decoder treats an `NSNull` and an absent key identically, so which of the two
// WebKit actually hands over does not need settling here. Longhand rather than
// through a builder helper, because the literal shape *is* the contract being
// pinned (ios/DESIGN-native-edit-menu.md §3).

// A title. The five verbs src/titleFormatOwner.ts emits — and it emits all five
// whatever the selection is, so this is the *only* active title payload there
// is. `empty` is not on the wire at all any more: the list no longer varies
// with the selection, so there was nothing left for the flag to distinguish
// (ios/DESIGN-native-edit-menu.md §3, §6).
let rangeMenu = decodeFormatMenu([
    "type": "setFormatMenu",
    "surface": "title",
    "items": [
        ["key": "bold", "title": "Bold"],
        ["key": "italic", "title": "Italic"],
        ["key": "strikethrough", "title": "Strikethrough"],
        ["key": "code", "title": "Inline code"],
        ["key": "clear", "title": "Clear formatting"],
    ],
])
assert(rangeMenu.surface == "title")
assert(rangeMenu.isActive)
// Wire order is preserved exactly. Not a formality: at most two custom verbs
// reach the compact callout bar, so a decoder that sorted would silently decide
// which verbs the user can see (§11 G0.5).
assert(rangeMenu.items.map(\.key) == ["bold", "italic", "strikethrough", "code", "clear"])
assert(rangeMenu.items.map(\.title) == [
    "Bold", "Italic", "Strikethrough", "Inline code", "Clear formatting",
])

// A caret publishes the same five. Pinned rather than assumed, because the
// caret list is what changed: `code` and `clear` decline a collapsed selection
// and used to be omitted for it, which made the LIST selection-dependent and
// therefore stale-able against a cache `buildMenu(with:)` reads synchronously.
// An inert row beats an unreachable verb — on iOS the callout is the only
// formatting surface there is (§6).
let caretMenu = decodeFormatMenu([
    "surface": "title",
    "items": [
        ["key": "bold", "title": "Bold"],
        ["key": "italic", "title": "Italic"],
        ["key": "strikethrough", "title": "Strikethrough"],
        ["key": "code", "title": "Inline code"],
        ["key": "clear", "title": "Clear formatting"],
    ],
])
assert(caretMenu.items.map(\.key) == rangeMenu.items.map(\.key))

// A leftover `empty` from an older bundle is ignored rather than rejected —
// the field is gone, not renamed, and a dev-server bundle predating the change
// must still decode. Same leniency as every other unknown key.
assert(decodeFormatMenu([
    "surface": "title",
    "empty": true,
    "items": [["key": "bold", "title": "Bold"]],
]).items.map(\.key) == ["bold"])

// No owner: exactly what the web side sends on blur, on nav-mode entry and on
// teardown (src/formatIntent.ts). `surface: null` is a real value here, not a
// missing key.
assert(decodeFormatMenu(["surface": NSNull(), "items": []]) == .inactive)

// Nothing recognisable at all — a truncated body, or a shape from some future
// bundle. Lenient in the same direction as everything else: offer nothing.
assert(decodeFormatMenu([:]) == .inactive)
assert(decodeFormatMenu(["surface": "title"]).isActive == false)
assert(decodeFormatMenu(["surface": 7, "items": [["key": "bold", "title": "Bold"]]]).surface == nil)

// One malformed item is dropped and its siblings survive, matching the
// `compactMap` leniency `setOutlines` applies (ios/OlApp/NativeBridge.swift).
let partial = decodeFormatMenu([
    "surface": "title",
    "items": [
        ["key": "bold", "title": "Bold"],
        ["key": "italic"],                        // no title
        ["title": "Strikethrough"],               // no key
        ["key": 3, "title": "Three"],             // key of the wrong type
        ["key": "code", "title": 4],              // title of the wrong type
        ["key": "clear", "title": "Clear formatting"],
    ],
])
assert(partial.items.map(\.key) == ["bold", "clear"])
assert(partial.isActive)

// Empty strings are the malformation the type checks alone let through: `""` is
// a String, so without an explicit test a `["key": "", "title": ""]` row
// decodes to a live menu row that renders blank and still fires — sending
// `format {key: ""}`, which no owner published and `runFormatIntent` declines,
// i.e. a visible row that does nothing.
let blanks = decodeFormatMenu([
    "surface": "title",
    "items": [
        ["key": "", "title": "Bold"],             // no key
        ["key": "italic", "title": ""],           // no title
        ["key": "", "title": ""],                 // neither
        ["key": "clear", "title": "Clear formatting"],
    ],
])
assert(blanks.items.map(\.key) == ["clear"])

// And the rejection happens before the dedupe insert, so an empty-titled row
// cannot consume its key and delete the well-formed sibling behind it — the
// same ordering guarantee `shadowed` below pins for a missing title.
let blankShadow = decodeFormatMenu([
    "surface": "title",
    "items": [["key": "bold", "title": ""], ["key": "bold", "title": "Bold"]],
])
assert(blankShadow.items.map(\.title) == ["Bold"])

// A duplicated key is the one malformation that could take the whole menu down
// rather than one row: identical `UIAction.Identifier`s make UIKit drop the
// containing menu silently. First occurrence wins, order is untouched.
let duplicated = decodeFormatMenu([
    "surface": "title",
    "items": [
        ["key": "bold", "title": "Bold"],
        ["key": "italic", "title": "Italic"],
        ["key": "bold", "title": "Bold again"],
    ],
])
assert(duplicated.items.map(\.key) == ["bold", "italic"])
assert(duplicated.items.map(\.title) == ["Bold", "Italic"])

// A row dropped for a missing title must not also consume its key, or one
// malformed item would silently delete a well-formed one further down.
let shadowed = decodeFormatMenu([
    "surface": "title",
    "items": [["key": "bold"], ["key": "bold", "title": "Bold"]],
])
assert(shadowed.items.map(\.title) == ["Bold"])

// `items` of the wrong type entirely: no rows, and therefore no group, even
// though a surface claimed the selection.
let malformed = decodeFormatMenu(["surface": "title", "items": "bold"])
assert(malformed.items.isEmpty)
assert(malformed.isActive == false)

// A bound on how much a payload can make `buildMenu(with:)` allocate. Nothing
// this app ships publishes more than five verbs, so the cap is insurance
// against a bundle bug rather than a trim of anything real — but `buildMenu`
// is called more often than a menu is presented (§11), and one `UIAction` per
// row per build is the cost being capped.
let flood = decodeFormatMenu([
    "surface": "title",
    "items": (0..<50).map { ["key": "k\($0)", "title": "Verb \($0)"] },
])
assert(flood.items.count == FormatMenu.maxItems)
// The bound keeps the *first* rows, because wire order is what decides which
// verbs reach page one of the compact bar (§11 G0.5).
assert(flood.items.first?.key == "k0")
assert(flood.items.last?.key == "k\(FormatMenu.maxItems - 1)")

// The cap is applied after per-row filtering, not to the raw array: a payload
// whose leading rows are malformed still yields the good ones behind them.
let cappedAfterFiltering = decodeFormatMenu([
    "surface": "title",
    "items": (0..<50).map { ["key": "k\($0)"] } + [["key": "bold", "title": "Bold"]],
])
assert(cappedAfterFiltering.items.map(\.key) == ["bold"])

// The identifiers UIKit will see: prefixed by the group's own identifier, and
// distinct across the menu.
assert(rangeMenu.items.first?.actionIdentifier == "ol.format.bold")
assert(FormatMenu.menuIdentifier == "ol.format")
let identifiers = rangeMenu.items.map(\.actionIdentifier)
assert(Set(identifiers).count == identifiers.count)

print("ok — decodeFormatMenu")
