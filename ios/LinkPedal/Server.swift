import Foundation

/// Where the GLYDE Link server is. In the Simulator that's this Mac. On a phone, it's the Mac's address on your Wi-Fi.
enum Server {
    static let key = "server"
    static let standard = "http://localhost:3000"

    /// Turns what was typed into an address: "mac.local" becomes http://mac.local:3000.
    static func url(from typed: String) -> URL? {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        guard var parts = URLComponents(string: text.contains("://") ? text : "http://\(text)"),
              let scheme = parts.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = parts.host, !host.isEmpty else { return nil }
        if scheme == "http", parts.port == nil { parts.port = 3000 }
        parts.user = nil; parts.password = nil; parts.path = "/"; parts.query = nil; parts.fragment = nil
        return parts.url
    }

    static func isSame(_ a: URL, _ b: URL) -> Bool {
        a.scheme?.lowercased() == b.scheme?.lowercased() && a.host()?.lowercased() == b.host()?.lowercased() && a.port == b.port
    }
}
