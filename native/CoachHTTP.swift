// The request rules of CoachServer as pure functions over bytes, headers and paths, so they are tested without a
// socket or a model (native/tests, `swift test --package-path native`). Foundation only: the tests run anywhere.
// Host and Origin follow server/bridge.js in loopback mode, the coach server's only mode.
import Foundation

/// A request whose head and body have fully arrived. Header names are lower case.
struct HTTPRequest: Equatable {
    let method: String
    let target: String
    let headers: [String: String]
    let body: Data
}

/// What the bytes received so far on a connection amount to.
enum RequestParse: Equatable {
    /// Read more: the head or the body is not all here yet.
    case incomplete
    /// Not HTTP, or past every size limit: drop the connection without an answer.
    case malformed
    /// Answer with this status and error message, then close.
    case refused(status: Int, error: String)
    case complete(HTTPRequest)
}

enum CoachHTTP {
    static let maxBody = 64 * 1024
    /// The request line and headers, without the blank line that ends them.
    static let maxHead = 8 * 1024

    private static let headEnd = Data("\r\n\r\n".utf8)
    private static let loopbackHost = #"^(localhost|127\.0\.0\.1|\[::1\]):([0-9]+)$"#
    private static let localOrigin =
        #"^(https?://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?|capacitor://localhost)$"#
    private static let asciiDigits = UInt8(ascii: "0")...UInt8(ascii: "9")
    private static let mimeTypes = [
        "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8",
        "json": "application/json", "webmanifest": "application/manifest+json", "png": "image/png",
        "svg": "image/svg+xml", "woff2": "font/woff2", "woff": "font/woff", "ico": "image/x-icon",
        "txt": "text/plain; charset=utf-8", "wasm": "application/wasm",
    ]

    /// Reads one request from the bytes a connection has delivered so far.
    static func parse(_ buffer: Data) -> RequestParse {
        // Without its blank line, a buffer this long already holds more head than maxHead.
        guard let split = buffer.range(of: headEnd) else {
            return buffer.count >= maxHead + headEnd.count ? .malformed : .incomplete
        }
        let head = buffer[..<split.lowerBound]
        if head.count > maxHead { return .malformed }
        var lines = String(decoding: head, as: UTF8.self).components(separatedBy: "\r\n")
        let requestLine = lines.removeFirst().split(separator: " ")
        guard requestLine.count >= 2 else { return .malformed }
        let headers = parseHeaders(lines)
        guard let length = contentLength(headers["content-length"] ?? "0") else {
            return .refused(status: 400, error: "bad Content-Length")
        }
        if length > maxBody { return .refused(status: 413, error: "too large") }
        let body = buffer[split.upperBound...]
        if body.count < length { return .incomplete }
        return .complete(HTTPRequest(method: String(requestLine[0]), target: String(requestLine[1]), headers: headers,
                                     body: Data(body.prefix(length))))
    }

    /// RFC 9110: one or more ASCII digits. Int(_:) alone would also take a sign.
    private static func contentLength(_ value: String) -> Int? {
        guard !value.isEmpty, value.utf8.allSatisfy(asciiDigits.contains) else { return nil }
        return Int(value)
    }

    private static func parseHeaders(_ lines: [String]) -> [String: String] {
        var headers: [String: String] = [:]
        for line in lines {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            headers[line[..<colon].lowercased()] = value
        }
        return headers
    }

    /// Only this machine's own pages may use the server. The Host must name this server, loopback address and
    /// port, as a DNS-rebinding page sends its own host name. An Origin, when sent, must be local, and a POST
    /// must carry one (every browser sends it): JSONDecoder ignores Content-Type, so without this rule any
    /// website could send a no-cors text/plain POST to /ask or /open-settings.
    static func allowed(method: String, headers: [String: String], port: UInt16) -> Bool {
        let host = headers["host"]?.lowercased() ?? ""
        guard host.range(of: loopbackHost, options: .regularExpression) != nil,
              let hostPort = host.split(separator: ":").last.flatMap({ UInt16($0) }), hostPort == port
        else { return false }
        guard let origin = headers["origin"] else { return method != "POST" }
        return origin.range(of: localOrigin, options: .regularExpression) != nil
    }

    /// The route of a request target: its path without the query, and without the optional /coach prefix that
    /// the Vite dev proxy strips.
    static func routePath(_ target: String) -> String {
        let path = String(target.split(separator: "?", maxSplits: 1).first ?? "/")
        return path.hasPrefix("/coach/") ? String(path.dropFirst("/coach".count)) : path
    }

    /// The file a GET for `path` serves from `root`, or nil when the path (percent-encoded `..` included)
    /// resolves outside the web root.
    static func staticFile(root: URL, path: String) -> URL? {
        let base = root.standardizedFileURL
        let decoded = path.removingPercentEncoding ?? path
        let relative = decoded == "/" ? "/index.html" : decoded
        let url = base.appendingPathComponent(String(relative.dropFirst())).standardizedFileURL
        return url.path.hasPrefix(base.path + "/") ? url : nil
    }

    static func mimeType(of url: URL) -> String {
        mimeTypes[url.pathExtension.lowercased()] ?? "application/octet-stream"
    }
}
