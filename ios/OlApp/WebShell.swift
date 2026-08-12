import SwiftUI
import WebKit

/// Owns the single WKWebView the whole app runs in.
@MainActor
final class WebShell: ObservableObject {
    let webView: WKWebView
    let source: WebSource

    init(bridge: NativeBridge, source: WebSource = .current) {
        self.source = source

        let config = WKWebViewConfiguration()
        // The default store is the persistent one. `.nonPersistent()` would
        // throw away IndexedDB — and with it Dexie, y-dexie and every local
        // Y.Doc — on each launch.
        config.websiteDataStore = .default()
        config.setURLSchemeHandler(BundledWebSchemeHandler(), forURLScheme: WebSource.scheme)
        config.userContentController.addScriptMessageHandler(
            bridge, contentWorld: .page, name: NativeBridge.handlerName
        )
        config.userContentController.addUserScript(
            WKUserScript(source: Self.bootstrap, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )

        // A plain `WKWebView` here would keep WebKit's Format group in the
        // selection callout. `OlApp/OlWebView.swift` is the subclass that
        // removes it, and its header is where the reason the override cannot
        // live on anything wrapping this view is written down.
        webView = PlatformWebView.make(configuration: config)
        // The two wires the edit menu needs: where `buildMenu` reads the web
        // app's published verbs from, and where a tapped one goes. Both are
        // set through the same factory so this file keeps the single `#if` it
        // has always had. `self` is capturable here and not one statement
        // earlier — `webView` is the last stored property assigned, so the
        // initializer is only now finished.
        PlatformWebView.connect(
            webView,
            bridge: bridge,
            onFormat: { [weak self] key in
                self?.send("format", ["key": key])
            },
            // Stage 6a: the web app has no `outline-command` case yet, so these
            // land in `onNativeCommand`'s switch and fall through. Deliberate —
            // it makes the bar testable on device before any web change, and an
            // unhandled command type is exactly as harmless in this direction as
            // the README's dev-server skew makes it in the other.
            onOutlineCommand: { [weak self] command in
                self?.send("outline-command", ["command": command])
            }
        )
        // Half of the overscroll fix; the other half is `html[data-native]` in
        // src/styles.css, which stops the document overflowing at all. Both are
        // needed: WebKit gives the document scroller a bounce even when nothing
        // overflows it, and on device that outer bounce wins the gesture from
        // the outline's own scroller — the app reads as sliding around inside
        // itself. Inner `overflow: auto` containers keep their own bounce,
        // which is the part that should feel like iOS.
        #if canImport(UIKit)
        webView.scrollView.bounces = false
        #endif
        #if DEBUG
        webView.isInspectable = true  // Safari ▸ Develop ▸ <device> ▸ ol
        #endif
        webView.load(URLRequest(url: source.startURL))
    }

    /// Injected before any page script so the web app can feature-detect the
    /// native shell without a build-time flag.
    private static let bootstrap = """
    window.ol = window.ol || {};
    window.ol.native = true;
    window.ol.call = (type, payload) =>
      window.webkit.messageHandlers.\(NativeBridge.handlerName)
        .postMessage(Object.assign({ type }, payload || {}));
    """

    /// Native → web. The web app opts in by defining `window.ol.onNativeCommand`.
    func send(_ type: String, _ payload: [String: Any] = [:]) {
        var command = payload
        command["type"] = type
        Task {
            do {
                _ = try await webView.callAsyncJavaScript(
                    "window.ol?.onNativeCommand?.(command)",
                    arguments: ["command": command],
                    in: nil,
                    contentWorld: .page
                )
            } catch {
                // Still fire-and-forget: there is no caller to report to, and
                // the web side treats a command that never lands as an ordinary
                // state rather than an error. The log exists because the two
                // failures are indistinguishable from the outside — a `format`
                // that never reaches the page looks exactly like a menu item
                // that was never wired — and the only check either has is a
                // human tapping the callout (ios/README.md, "Tap checklist").
                #if DEBUG
                print("ol: send(\(type)) failed: \(error)")
                #endif
            }
        }
    }

    /// The actual experiment: does this origin's IndexedDB survive, and will
    /// WebKit grant it persistent storage inside a WKWebView?
    func storageReport() async -> String {
        let js = """
        const s = navigator.storage;
        const persisted = s?.persisted ? await s.persisted() : null;
        const granted = s?.persist ? await s.persist() : null;
        const estimate = s?.estimate ? await s.estimate() : {};
        const databases = indexedDB.databases
          ? (await indexedDB.databases()).map(d => d.name)
          : null;
        return JSON.stringify({
          origin: location.origin,
          serviceWorker: 'serviceWorker' in navigator,
          persisted, granted,
          usage: estimate.usage ?? null,
          quota: estimate.quota ?? null,
          databases,
        }, null, 2);
        """
        do {
            let result = try await webView.callAsyncJavaScript(js, in: nil, contentWorld: .page)
            return result as? String ?? String(describing: result)
        } catch {
            return "probe failed: \(error.localizedDescription)"
        }
    }
}

/// The one place the shell is platform-specific. A macOS target is this `#else`
/// branch plus a target in the project file.
#if canImport(UIKit)
struct WebViewContainer: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ webView: WKWebView, context: Context) {}
}
#else
struct WebViewContainer: NSViewRepresentable {
    let webView: WKWebView
    func makeNSView(context: Context) -> WKWebView { webView }
    func updateNSView(_ webView: WKWebView, context: Context) {}
}
#endif
