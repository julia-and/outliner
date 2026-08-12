import UniformTypeIdentifiers
import WebKit

/// Serves the Vite build over a custom scheme so the web app gets a real,
/// stable origin. `file://` would render the markup but hands IndexedDB an
/// opaque origin — and IndexedDB is the layer this experiment exists to test.
///
/// ponytail: reads the whole file into memory, no Range support, no ETag. Add
/// streaming when something in `dist/` is big enough for the WebView to want a
/// partial fetch (video).
final class BundledWebSchemeHandler: NSObject, WKURLSchemeHandler {
    private let root: URL

    /// `dist/` is a folder reference to the repo's Vite output, so its on-disk
    /// name is what lands in the bundle.
    init(root: URL = Bundle.main.resourceURL!.appendingPathComponent("dist")) {
        self.root = root.standardizedFileURL
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, let file = resolve(url) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        do {
            let data = try Data(contentsOf: file)
            let response = HTTPURLResponse(
                url: url,
                statusCode: 200,
                httpVersion: "HTTP/1.1",
                headerFields: [
                    "Content-Type": Self.mimeType(for: file),
                    "Content-Length": String(data.count),
                    // The WebView is the only client, and the bundle is the
                    // cache. Keeps stale assets from surviving a reinstall.
                    "Cache-Control": "no-store",
                ]
            )!
            task.didReceive(response)
            task.didReceive(data)
            task.didFinish()
        } catch {
            task.didFailWithError(error)
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

    /// Maps a request path to a file under `root`. Unknown extensionless paths
    /// fall back to `index.html` so client-side routes deep-link. Anything that
    /// escapes `root` is refused.
    ///
    /// Not private so `Tests/main.swift` can exercise it without a WebView.
    func resolve(_ url: URL) -> URL? {
        let path = url.path.isEmpty || url.path == "/" ? "/index.html" : url.path
        let candidate = root.appendingPathComponent(path).standardizedFileURL
        guard candidate.path == root.path || candidate.path.hasPrefix(root.path + "/") else {
            return nil
        }
        if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
        guard candidate.pathExtension.isEmpty else { return nil }
        let index = root.appendingPathComponent("index.html")
        return FileManager.default.fileExists(atPath: index.path) ? index : nil
    }

    /// `UTType` has no entry for the web font formats, and a font served as
    /// `application/octet-stream` fails silently — the UI just renders wrong.
    private static let explicitTypes = [
        "woff": "font/woff",
        "woff2": "font/woff2",
        "ttf": "font/ttf",
        "otf": "font/otf",
        "mjs": "text/javascript",
    ]

    private static func mimeType(for file: URL) -> String {
        let ext = file.pathExtension.lowercased()
        if let explicit = explicitTypes[ext] { return explicit }
        let type = UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
        // `index.html` carries its own <meta charset>, but nothing else in the
        // build does. Without this, a bundle chunk holding a non-ASCII string —
        // every compiled lingui catalog — is at the mercy of WebKit's guess.
        return type.hasPrefix("text/") ? "\(type); charset=utf-8" : type
    }
}
