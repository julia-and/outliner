import Foundation

/// The `setFormatMenu` payload, decoded: what the web app last said its focused
/// editor can do to the current selection, and the verbs to offer for it.
///
/// **Foundation only, and that is a rule rather than a coincidence.** This file
/// is named on the `swiftc` line in ios/README.md, the only automated check the
/// shell has — it builds on the host Mac, with no simulator and no iOS SDK. One
/// `import UIKit` here and that check stops covering the decoder *silently*: the
/// app would still build, so nothing fails until somebody notices the line no
/// longer mentions this file. Everything that can be decided without a `UIMenu`
/// is therefore decided here, including the identifier strings only UIKit ever
/// consumes (`actionIdentifier` below).
struct FormatMenu: Equatable {
    /// One row of the menu.
    struct Item: Equatable {
        /// The verb, echoed back verbatim as `format {key}` when the row is
        /// tapped. Opaque to Swift on purpose: only the web owner that
        /// published a key knows which keys it accepts, and `runFormatIntent`
        /// re-validates every one against that owner's live list
        /// (src/formatIntent.ts). An enum here would mean a new web verb could
        /// not be tapped until the binary was rebuilt — and the binary
        /// routinely lags the bundle in dev-server mode (ios/README.md:20-23).
        let key: String

        /// Already translated, by lingui, at the moment the web side built the
        /// payload (src/titleFormatOwner.ts). Keeping titles on the wire is
        /// what stops this feature from widening the English-only gap the nav
        /// bar has (ios/README.md, "Deliberately skipped"); a hardcoded Swift
        /// string here would be the start of a second one.
        let title: String

        /// The `UIAction.Identifier` for this row.
        ///
        /// Built here, in the file with no UIKit and a test, because a
        /// duplicated identifier anywhere in the menu tree makes UIKit drop the
        /// *containing menu* with nothing logged — a web bug that published
        /// `bold` twice would present as "the native menu stopped working".
        /// `decodeFormatMenu` is what guarantees these are distinct; this
        /// property is what makes the guarantee assertable without a simulator.
        var actionIdentifier: String { "\(FormatMenu.menuIdentifier).\(key)" }
    }

    /// `nil` means "contribute nothing" — the plain WebKit callout, minus the
    /// Format group `OlWebView` removes unconditionally.
    ///
    /// Carried rather than collapsed into a `Bool` because Stage 3 adds a
    /// second surface (`"body"`) and will need to tell them apart; Stage 2
    /// reads it only through `isActive`.
    let surface: String?

    /// In the order the menu must show them, which is the order they arrived
    /// in. Never sorted, never reordered — see `decodeFormatMenu`.
    ///
    /// **There is no `empty` beside this any more.** The wire used to carry a
    /// caret-vs-range boolean, and the web side used to vary this list by it —
    /// three verbs at a caret, five over a range. Both are gone together
    /// (ios/DESIGN-native-edit-menu.md §3, §6): the list is now the same five
    /// verbs whatever the selection is, because a list that varies with the
    /// selection is a list that can be *stale*, and on iOS a verb missing from
    /// the callout has no other surface to be reached from. Nothing in this app
    /// ever read `empty`, so removing it cost no behaviour — but a decoder that
    /// still accepted it would quietly suggest the distinction still exists.
    let items: [Item]

    /// The state before any payload arrives, and the state a malformed one
    /// decodes to.
    static let inactive = FormatMenu(surface: nil, items: [])

    /// Identifier of the inline group `OlWebView` inserts, and the prefix every
    /// row identifier is built from.
    static let menuIdentifier = "ol.format"

    /// The most rows this app will ever build a `UIAction` for.
    ///
    /// The title publishes five and Stage 3's body will publish three, so this
    /// is not a trim of anything real — it is a bound on what an untrusted
    /// payload can make `buildMenu(with:)` allocate. That method is not a
    /// per-presentation callback: the Stage 0 spike logged more builds than
    /// presentations, one of them 113 ms after a menu was already on screen
    /// with no gesture in between, and `OlWebView`'s own header commits it to
    /// being cheap and allocation-light. A bundle bug that published a thousand
    /// rows would otherwise be a thousand `UIAction`s per build, several builds
    /// per presentation, silently.
    ///
    /// Ten rather than five: a bound is insurance, not a schema, and a Stage 3
    /// or Stage 4 list that grows by a verb should not have to be shipped
    /// alongside a new binary to be visible.
    static let maxItems = 10

    /// Whether to insert a group at all.
    ///
    /// Both halves matter. `surface == nil` is the web app saying it has no
    /// focused editor (nav mode, blur, a page that has not claimed the slot
    /// yet). An empty `items` with a surface is not something the web side
    /// emits, but it is exactly what a lenient decode of a malformed payload
    /// produces, and an inline `UIMenu` with no children is a group that
    /// renders as nothing while still being inserted.
    var isActive: Bool { surface != nil && !items.isEmpty }
}

/// Decodes the flattened `setFormatMenu` body.
///
/// The body is the whole message dictionary, not a nested object:
/// `window.ol.call` flattens the payload with `Object.assign({ type }, payload)`
/// (ios/OlApp/WebShell.swift:51-53), so `surface` and `items` arrive as
/// top-level keys beside `type`.
///
/// **Total, not failable, and lenient per field** — the same shape as the
/// `setOutlines` decode a few lines away in NativeBridge.swift, for the same
/// reason: there is no caller that could act on a `nil` differently. A malformed
/// payload has to mean "offer nothing", because the alternative — rejecting the
/// promise — is swallowed by `notifyNative` on the web side (src/native.ts:52-63)
/// and would leave the previous, now certainly wrong, menu in place. Degradation
/// here is always *missing*, never *wrong*: the menu carries verbs and no state,
/// so the worst a bad decode can do is offer the wrong list, and every verb is
/// re-resolved against the live editor when it fires
/// (ios/DESIGN-native-edit-menu.md §6).
func decodeFormatMenu(_ body: [String: Any]) -> FormatMenu {
    // Dropped per item, so one malformed row cannot void the menu — the same
    // `compactMap` leniency `setOutlines` applies to one malformed outline
    // (ios/OlApp/NativeBridge.swift:74-78).
    //
    // The dedupe is the part that is not merely stylistic. Duplicate keys reach
    // `UIAction.Identifier` unchanged, and a duplicate identifier silently drops
    // the menu that contains it (see `Item.actionIdentifier`), so the first
    // occurrence wins and later ones are dropped here where a test can see it.
    // `seen` is a membership tracker, never the source of the output: building
    // the list *from* a `Set` would destroy wire order, and wire order is the
    // whole of the item design — the compact callout bar fits at most two custom
    // verbs before the chevron, so the first two published are the only two on
    // page one (ios/DESIGN-native-edit-menu.md §11 G0.5).
    //
    // `key`/`title` are checked before `seen` is touched, so a row dropped for a
    // missing title does not also shadow a well-formed sibling with the same key.
    // The emptiness checks sit on that same side of the dedupe for the same
    // reason: `""` is a String, so a `["key": "", "title": ""]` row would
    // otherwise pass the type checks, claim the empty key and go on to render as
    // a live, blank, tappable row that fires `format {key: ""}` — a key no
    // owner publishes, so `runFormatIntent` declines it and the user gets a row
    // that visibly does nothing (src/formatIntent.ts). A blank title is not a
    // decode this app can render honestly, so it is not a decode it accepts.
    var seen = Set<String>()
    let items = (body["items"] as? [[String: Any]] ?? []).compactMap {
        raw -> FormatMenu.Item? in
        guard let key = raw["key"] as? String,
              let title = raw["title"] as? String,
              !key.isEmpty, !title.isEmpty,
              seen.insert(key).inserted
        else { return nil }
        return FormatMenu.Item(key: key, title: title)
    }
    // Applied after the per-row filtering rather than to the raw array, so a
    // payload whose first rows are malformed still yields the well-formed ones
    // behind them. See `FormatMenu.maxItems` for why there is a bound at all.
    .prefix(FormatMenu.maxItems)

    return FormatMenu(
        // `surface: null` is a real value on this wire, not a hypothetical: it
        // is what the web side sends for "no owner" (src/formatIntent.ts).
        // Whether WebKit hands a JS `null` across as `NSNull` or drops the key,
        // `as? String` answers `nil` and no special case is needed. Checked by
        // round-tripping that exact payload through the live bridge, which is a
        // check of the outcome rather than of the mechanism.
        surface: body["surface"] as? String,
        items: Array(items)
    )
}
