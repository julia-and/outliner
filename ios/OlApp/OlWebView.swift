import WebKit

#if canImport(UIKit)
import UIKit

/// The `WKWebView` the app actually runs in, and the one place a native
/// edit-menu decision is allowed to live.
///
/// **Why the override is on the web view and not on something wrapping it.**
/// `UIMenuSystem.context` walks the responder chain, the chain reaches the web
/// view before anything containing it (the spike logged the order: web view →
/// wrapper view → view controller → app delegate), and the walk stops at the
/// first responder whose `buildMenu(with:)` changes the builder.
/// The Stage 0 spike reproduced that asymmetry under real presentations
/// (ios/DESIGN-native-edit-menu.md §5.1, §11 G0.1): every build that mutated
/// the builder logged no responder above the web view running at all, while
/// every build that left the builder untouched — a non-rich selection taking
/// the early return below, or a control launch with the removal switched off —
/// let the wrapper view, the view controller and the app delegate each run in
/// turn. The halt is caused by the mutation, not by the override existing. A
/// wrapper would therefore have fired on some selections and silently not on
/// others, which is the failure mode that is expensive to diagnose later.
///
/// **Corollary, and the thing to know before adding any menu code anywhere in
/// this app: once this override mutates the builder, nothing above it in the
/// chain is ever consulted again.** Measured, not theorised. All future menu
/// work funnels through this method; a `buildMenu` added further up would run
/// only on the presentations where this one does nothing.
///
/// **Budget.** `buildMenu(with:)` is not a per-presentation callback. The spike
/// logged more builds than presentations, one of them 113 ms after a menu had
/// been presented and before that same menu was dismissed, with no gesture in
/// between. Keep this method cheap, allocation-light, free of side effects and
/// safe to re-enter.
///
/// This is Stages 1 and 2 of ios/DESIGN-native-edit-menu.md §7: remove WebKit's
/// Format group unconditionally, then offer the web app's own verbs where the
/// web app has claimed the selection. Stage 2 covers titles only — the Crepe
/// body claims nothing yet, so a body selection gets the removal and no
/// replacement until Stage 3. Nothing here is a palette: no SF Symbols, no
/// `UIAction.state`, no `keepsMenuPresented`, all Stage 4 and all gated on
/// rendering questions the spike did not answer.
final class OlWebView: WKWebView {
    /// The menu cache, read synchronously below.
    ///
    /// Weak, and pointing at the decoder rather than holding a copy of the
    /// payload: `NativeBridge` is a `@StateObject` owned by `RootView`
    /// (RootView.swift:4-12) and outlives this view, which is owned by the
    /// `WebShell` that holds the same bridge. A strong reference would make
    /// this a second owner of an object that already has one, and a pushed copy
    /// would need a path from the bridge into a view it is constructed before
    /// and never learns about — `WebShell.init` is the only place that holds
    /// both, which is why the wiring is there (WebShell.swift:30-39).
    ///
    /// No `await` is involved in reading it: `NativeBridge` is `@MainActor`
    /// (NativeBridge.swift:8-9) and `buildMenu(with:)` inherits main-actor
    /// isolation from `UIResponder`, so this is a plain synchronous load. That
    /// property is the reason a cache is viable at all.
    weak var bridge: NativeBridge?

    /// Called with the tapped row's `key`. `WebShell` wires it to
    /// `send("format", ["key": key])` (WebShell.swift:37-39).
    ///
    /// **The callout is already dismissing when this runs.** The Stage 0 spike
    /// logged `ACTION FIRED` and `willDismissEditMenu` in the same millisecond,
    /// off the one gesture (§11). So a handler gets exactly one shot: no
    /// follow-up UI, no second toggle, nothing that assumes the menu is still on
    /// screen. It is also the concrete reason a multi-toggle palette is a
    /// separate stage — without `keepsMenuPresented` there is nothing left to
    /// toggle against.
    ///
    /// A closure rather than a `weak var shell: WebShell?` because this class
    /// has no business knowing what happens to a tapped verb; the bridge hop,
    /// the JS call and its error handling all belong to `WebShell`.
    var onFormat: ((String) -> Void)?

    override func buildMenu(with builder: UIMenuBuilder) {
        // `super` first — but not for the reason §5.3 gives. The spike logged
        // `com.apple.menu.format` already present in the builder *before* this
        // call on every build it recorded, so `super` is not what inserts the
        // group being removed below. What `super` does contribute here was
        // never established: the probe dumped the tree after `super` and never
        // before it. Two things are known, and they are enough — skipping the
        // superclass's own build is not something to do blind, and super-first
        // is the only ordering the spike ever ran. There is no A/B for
        // remove-before-`super`; do not assume it is equivalent.
        super.buildMenu(with: builder)

        // Defensive, and worth saying so plainly: across the whole Stage 0 run
        // the web view was only ever asked by the context system, never by the
        // main one, even with Command held (§11 G0.1). This guard was never
        // exercised there. It stays for the path the spike could not drive —
        // this app ships to iPad, where a hardware keyboard puts a real menu
        // bar on screen — because removing `.format` from the main system would
        // strip Format from that menu bar wholesale, which is a different
        // change from the one being made here.
        //
        // `TARGETED_DEVICE_FAMILY = "1,2"` in *both* configurations
        // (ios/Ol.xcodeproj/project.pbxproj:201 Debug, :224 Release). That file
        // carries a duplicated settings block per configuration, so a single
        // line number into it is always half an answer and drifts the moment
        // Xcode rewrites the file — cite the setting name first, the lines
        // second.
        guard builder.system == .context else { return }

        // WebKit's own answer to "is the current selection richly editable",
        // read synchronously at the moment the menu is built. It is the one
        // input to this decision that cannot be stale, which is exactly why the
        // design pulls it here instead of gating on anything the web app pushes
        // (§6.3) — and why later stages must keep the *removal* on this gate
        // even once they have a cache to consult for other things.
        //
        // Measured rather than assumed (§11, "guards" row): true in a rich
        // contenteditable, false for `contenteditable="plaintext-only"`, for a
        // `<textarea>`, and for a non-editable selection — in each of which
        // this early return left WebKit's menu exactly as WebKit built it. All
        // four legs were read against a *presented* menu, the non-editable one
        // included: the F1 run selected `user-select: all` static text, a
        // callout was presented over it, and it was WebKit's own, untouched.
        // (An earlier note here said that selection could not be synthesized
        // and inferred the leg from the `false` reading alone. It was
        // synthesized, and the inference is now a measurement.)
        //
        // `super.`, deliberately: an unqualified call dispatches back into this
        // class, so the day anything here overrides `canPerformAction` this
        // guard would start reading our own answer instead of WebKit's. Stage 1
        // overrides nothing else, and there is a second reason to keep it that
        // way: §11 measured `canPerformAction(toggleBoldface:)` being asked of
        // the responder 9–12 times per keypress while Command is held, so an
        // override *there* is a hot path in a way this method is not.
        guard super.canPerformAction(#selector(UIResponder.toggleBoldface(_:)),
                                     withSender: nil)
        else { return }

        // Unconditional past the gate above, in this stage and in every later
        // one: nothing the web app pushes gets a say in whether the group goes.
        // An async push can be stale at the instant the menu is built, and
        // gating removal on it would leave WebKit's commands in place on
        // precisely the presentations where this app contributes nothing of its
        // own — the worst of both menus.
        //
        // What the removal costs wherever nothing replaces it — the Crepe body
        // until Stage 3, the template modal that §9 keeps out of this on purpose
        // (its Crepe is built inline, not through `buildCrepeEditor`, so it gets
        // the beforeinput guard and nothing else), and any title the user has
        // escaped to nav mode, where the web side publishes nothing. Nothing
        // is corrupted by the absence. Underline is pure gain: neither schema in
        // this app has the mark, so WebKit's item could only ever produce a
        // flash of `<u>` that the next re-parse deletes
        // (src/editor/formatInputGuard.ts:13-20). Bold and Italic are a genuine
        // trade either way — if the callout's items emit `formatBold` /
        // `formatItalic`, `formatInputGuard` had already rerouted them to this
        // app's real commands and hiding them removes something that worked; if
        // they reach WebKit's editing command by some path that never fires
        // `beforeinput`, they were rewriting the contenteditable behind
        // ProseMirror's back and removing them is the fix. Which of the two
        // holds on a device has not been measured (formatInputGuard.ts:73-78).
        builder.remove(menu: .format)

        // Insertion, unlike the removal, IS gated on the pushed cache — and on
        // nothing else. No claim means no group, which is Stage 1's behaviour
        // exactly: the plain WebKit callout minus Format. The gate is a value
        // that may be older than this menu, and that is designed for rather
        // than mitigated: the items carry verbs and never state, so a stale
        // cache can offer the wrong *list*, never produce a wrong *write* —
        // `runFormatIntent` re-validates the key against whichever editor holds
        // the slot at intent time, and the title owner refuses to write to a
        // row that is no longer editable (src/formatIntent.ts:234-245,
        // src/titleFormatOwner.ts:147-161).
        let menu = bridge?.formatMenu ?? .inactive
        guard menu.isActive else { return }

        // Rebuilt on every call rather than cached, which is a decision the
        // budget in this file's header permits and any cache would fight: an
        // array held here would have to be invalidated from the bridge, i.e. a
        // push path into this view that deliberately does not exist.
        //
        // Every element carries a unique identifier because a duplicate one
        // anywhere in the tree makes UIKit drop the menu containing it, with
        // nothing logged. The keys come off the wire, so that is a data
        // question, and it is answered in `decodeFormatMenu` where the README's
        // `swiftc` check can assert it (FormatMenu.swift).
        //
        // `afterMenu: .standardEdit` puts this group between
        // `com.apple.menu.standard-edit` and `com.apple.menu.replace`, measured
        // in the spike's final tree — so what the first custom verb displaces
        // from the compact bar is `Replace…`, not Look Up or Share. Only two
        // custom verbs reach that bar before the `›` chevron (one at a caret),
        // which is why the wire order matters and why nothing on this path
        // sorts (§11 G0.5, src/titleFormatOwner.ts:27-62).
        builder.insertSibling(
            UIMenu(
                title: "",
                identifier: UIMenu.Identifier(FormatMenu.menuIdentifier),
                options: .displayInline,
                children: menu.items.map { item in
                    UIAction(
                        title: item.title,
                        identifier: UIAction.Identifier(item.actionIdentifier)
                    ) { [weak self] _ in
                        self?.onFormat?(item.key)
                    }
                }
            ),
            afterMenu: .standardEdit
        )
    }
}

/// The platform seam for constructing the web view.
///
/// `WebShell.webView` has to stay typed `WKWebView`: the `NSViewRepresentable`
/// branch at WebShell.swift:121-125 and `RootView.swift:16` both take it as one,
/// and a macOS build has no `OlWebView` to name. So the split is a factory
/// rather than a second stored-property type, and it lives in this file so that
/// WebShell.swift keeps the single `#if` it already had.
///
/// `@MainActor` is not decoration: `WKWebView`'s initializers are
/// main-actor-isolated, so without it this file is silent under the project's
/// `SWIFT_VERSION = 5.0` — set in both configurations,
/// ios/Ol.xcodeproj/project.pbxproj:157 Debug and :177 Release — and warns
/// `#ActorIsolatedCall`, "call to main actor-isolated initializer
/// 'init(frame:configuration:)' in a synchronous nonisolated context", under
/// `-swift-version 6`. Compiled both ways against the iPhoneSimulator 26.5 SDK
/// to check that, rather than reasoned about. The `#else` branch carries the
/// annotation for the same reason.
@MainActor
enum PlatformWebView {
    static func make(configuration: WKWebViewConfiguration) -> WKWebView {
        OlWebView(frame: .zero, configuration: configuration)
    }

    /// Stage 2's two wires, in one call and behind the same seam, so `WebShell`
    /// needs neither a downcast nor a `#if` of its own.
    ///
    /// Separate from `make` because `onFormat` captures the `WebShell` and
    /// `webView` is the last stored property that initializer assigns
    /// (WebShell.swift:30) — `self` cannot be captured by an argument evaluated
    /// before that assignment has happened.
    static func connect(
        _ webView: WKWebView,
        bridge: NativeBridge,
        onFormat: @escaping (String) -> Void
    ) {
        guard let view = webView as? OlWebView else {
            // Unreachable through `make` above, which is the only producer —
            // and that is exactly why it is worth trapping. This is the single
            // wiring point for both of Stage 2's wires, so if it ever returns
            // early the cache is never read and no tapped row ever fires: the
            // callout falls back to Stage 1 behaviour (Format removed, nothing
            // put back) and looks, from the outside, like a web app that
            // stopped publishing. Nothing else in the app would log a word.
            // `assertionFailure` rather than a `precondition`: a debug build
            // stops on the mistake, a release build degrades the way the rest
            // of this feature does.
            assertionFailure("PlatformWebView.connect got a \(type(of: webView)), not an OlWebView")
            return
        }
        view.bridge = bridge
        view.onFormat = onFormat
    }
}
#else
/// macOS has no `OlWebView`: what Stage 1 removes is a group in the touch
/// selection callout, and the menu bar equivalent is AppKit's `NSMenu`, not a
/// `UIMenuBuilder`. This branch exists so WebShell.swift compiles unchanged
/// under the `NSViewRepresentable` path already waiting there.
///
/// Nothing compiles it today, and README's "a macOS target in the project file
/// is the rest of it" is optimistic: `swiftc -sdk macosx` over `OlApp/` fails
/// in `RootView.swift`, on `navigationBarTitleDisplayMode` and
/// `.topBarLeading`, both unavailable on macOS. The rest of the shell —
/// WebShell, this file, NativeBridge, the scheme handler — does build there.
@MainActor
enum PlatformWebView {
    static func make(configuration: WKWebViewConfiguration) -> WKWebView {
        WKWebView(frame: .zero, configuration: configuration)
    }

    /// Nothing to wire: with no `buildMenu` override there is no reader for the
    /// cache and nothing that can fire `onFormat`. The signature matches the
    /// UIKit branch so the call site stays seam-free; the arguments are dropped
    /// on purpose.
    static func connect(
        _ webView: WKWebView,
        bridge: NativeBridge,
        onFormat: @escaping (String) -> Void
    ) {}
}
#endif
