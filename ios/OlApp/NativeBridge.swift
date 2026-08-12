import WebKit

/// Native side of the Notion-style split: the web app owns the document, the
/// CRDT and the editor; the native shell owns chrome that is worth nativizing.
///
/// Web → native is `window.ol.call(type, payload)`, which returns a Promise.
/// Native → web is `WebShell.send(_:_:)`.
@MainActor
final class NativeBridge: NSObject, ObservableObject {
    static let handlerName = "ol"

    struct Outline: Identifiable, Equatable {
        let id: String
        let name: String
    }

    /// Mirrors the web app's Dexie query. Pushed on every change, so this is
    /// as live as the web UI is — renames included.
    @Published private(set) var outlines: [Outline] = []
    @Published private(set) var activeID: String?

    /// What the focused editor can format right now, read synchronously by
    /// `OlWebView.buildMenu(with:)` (OlApp/OlWebView.swift) while UIKit is
    /// assembling a selection callout.
    ///
    /// **Plain, and deliberately not `@Published`.** The two properties above
    /// are published because a SwiftUI view renders them; this one has no
    /// renderer at all. Publishing it would fire `objectWillChange` on the
    /// `@StateObject` at RootView.swift:4 — invalidating the whole
    /// `NavigationStack` body, both toolbar items and an `updateUIView` pass
    /// through `WebViewContainer` — on every claim, release and `active` flip,
    /// for a value no view reads. That is invalidation churn, not a data race:
    /// the consumer is synchronous UIKit code that wants the value at a point
    /// in time, not a subscription.
    ///
    /// **Nothing resets it.** There is no `WKNavigationDelegate` (ios/README.md,
    /// "Deliberately skipped") and this object is constructed once, in
    /// `RootView.init` (RootView.swift:8-12), so it outlives every page load: a
    /// dev-server reload leaves this cache warm, describing a page that no
    /// longer exists, until the new bundle's first push overwrites it. The web
    /// publisher scopes its dedupe per install for exactly that reason, so that
    /// first push always goes out (src/hooks/useNativeShell.ts:56-96). The
    /// window is survivable because the menu carries verbs and never state — a
    /// stale cache can offer the wrong *list* but can never produce a wrong
    /// *write*, since `runFormatIntent` re-validates each key against the live
    /// owner (src/formatIntent.ts:234-245).
    private(set) var formatMenu: FormatMenu = .inactive

    var title: String {
        outlines.first { $0.id == activeID }?.name ?? "ol"
    }
}

extension NativeBridge: WKScriptMessageHandlerWithReply {
    func userContentController(
        _ controller: WKUserContentController,
        didReceive message: WKScriptMessage
    ) async -> (Any?, String?) {
        guard let body = message.body as? [String: Any],
              let type = body["type"] as? String
        else {
            return (nil, "expected { type: String }")
        }

        switch type {
        case "ping":
            return (["pong": true], nil)

        case "setOutlines":
            // Hand-unpacked rather than round-tripped through Codable: the
            // payload is two fields and JSONSerialization would only add a
            // re-encode step between two things that are already dictionaries.
            let list = body["outlines"] as? [[String: Any]] ?? []
            outlines = list.compactMap {
                guard let id = $0["id"] as? String, let name = $0["name"] as? String
                else { return nil }
                return Outline(id: id, name: name)
            }
            activeID = body["activeId"] as? String
            return (nil, nil)

        case "setFormatMenu":
            // Stored and not acted on. The consumer is `buildMenu(with:)`,
            // which UIKit calls synchronously as it assembles a menu and cannot
            // be made to wait for an answer from the web app — so the answer
            // has to already be here when the callout appears
            // (ios/DESIGN-native-edit-menu.md §6). Everything about the shape
            // of the payload is decided in `decodeFormatMenu`, which is in a
            // UIKit-free file so the README's `swiftc` check can cover it.
            formatMenu = decodeFormatMenu(body)
            return (nil, nil)

        default:
            return (nil, "unknown message type: \(type)")
        }
    }
}
