import Foundation

/// Where the web app is loaded from.
///
/// Set `OL_DEV_SERVER` in the Xcode scheme (e.g. `http://192.168.1.10:5173`) to
/// point at `npm run dev` and get hot reload on device. Unset, the app serves
/// the Vite build over the `ol://` scheme.
enum WebSource {
    case devServer(URL)
    case bundled

    static let scheme = "ol"
    static let origin = URL(string: "ol://app/")!

    static let current: WebSource = {
        if let raw = ProcessInfo.processInfo.environment["OL_DEV_SERVER"],
           let url = URL(string: raw), url.scheme != nil {
            return .devServer(url)
        }
        return .bundled
    }()

    var startURL: URL {
        switch self {
        case .devServer(let url): return url
        case .bundled: return Self.origin
        }
    }
}
