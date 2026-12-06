// The coach server's request rules (CoachHTTP.swift): parsing, the Host and Origin checks and the web-root guard.
import Foundation
import XCTest

final class ParseTests: XCTestCase {
    private func request(_ text: String) -> Data { Data(text.utf8) }

    func testACompleteRequestYieldsItsMethodTargetHeadersAndBody() {
        let text = "POST /coach/ask HTTP/1.1\r\nHost: 127.0.0.1:5199\r\nContent-Length: 2\r\n\r\n{}"
        let parsed = CoachHTTP.parse(request(text))

        XCTAssertEqual(parsed, .complete(HTTPRequest(method: "POST", target: "/coach/ask",
                                                     headers: ["host": "127.0.0.1:5199", "content-length": "2"],
                                                     body: Data("{}".utf8))))
    }

    func testAHeadWithoutItsBlankLineNeedsMoreBytes() {
        XCTAssertEqual(CoachHTTP.parse(request("GET / HTTP/1.1\r\nHost: localhost:5199\r\n")), .incomplete)
    }

    func testABodyShorterThanItsContentLengthNeedsMoreBytes() {
        XCTAssertEqual(CoachHTTP.parse(request("POST /ask HTTP/1.1\r\nContent-Length: 5\r\n\r\n{}")), .incomplete)
    }

    func testBytesPastTheContentLengthAreNotPartOfTheBody() {
        let text = "POST /ask HTTP/1.1\r\nContent-Length: 2\r\n\r\n{}junk"
        guard case .complete(let parsed) = CoachHTTP.parse(request(text)) else {
            return XCTFail("not complete")
        }
        XCTAssertEqual(parsed.body, Data("{}".utf8))
    }

    func testARequestLineWithoutATargetIsMalformed() {
        XCTAssertEqual(CoachHTTP.parse(request("GET\r\n\r\n")), .malformed)
    }

    func testAHeadOverItsLimitIsMalformedEvenWithNoBody() {
        let padding = String(repeating: "a", count: CoachHTTP.maxHead)
        XCTAssertEqual(CoachHTTP.parse(request("GET / HTTP/1.1\r\nX-Pad: \(padding)\r\n\r\n")), .malformed)
    }

    func testAHeadOverItsLimitIsMalformedBeforeItsBlankLineArrives() {
        let padding = String(repeating: "a", count: CoachHTTP.maxHead)
        XCTAssertEqual(CoachHTTP.parse(request("GET / HTTP/1.1\r\nX-Pad: \(padding)")), .malformed)
    }

    func testAHeadOfExactlyItsLimitIsAccepted() {
        let start = "GET / HTTP/1.1\r\nX-Pad: "
        let text = start + String(repeating: "a", count: CoachHTTP.maxHead - start.utf8.count) + "\r\n\r\n"
        guard case .complete = CoachHTTP.parse(request(text)) else { return XCTFail("not complete") }
    }

    // RFC 9110: Content-Length is 1*DIGIT, so a sign, a space or a hex prefix makes it no length.
    func testAContentLengthThatIsNotOnlyDigitsIsABadRequest() {
        for length in ["-1", "ten", "+2", "2 2", "", "0x2"] {
            XCTAssertEqual(CoachHTTP.parse(request("POST /ask HTTP/1.1\r\nContent-Length: \(length)\r\n\r\n")),
                           .refused(status: 400, error: "bad Content-Length"), length)
        }
    }

    func testABodyOverTheLimitIsRefusedBeforeItArrives() {
        let text = "POST /ask HTTP/1.1\r\nContent-Length: \(CoachHTTP.maxBody + 1)\r\n\r\n"
        XCTAssertEqual(CoachHTTP.parse(request(text)), .refused(status: 413, error: "too large"))
    }

    func testHeaderNamesAreCaseInsensitiveAndValuesTrimmed() {
        let text = "GET / HTTP/1.1\r\nHOST:   localhost:5199  \r\n\r\n"
        guard case .complete(let parsed) = CoachHTTP.parse(request(text)) else {
            return XCTFail("not complete")
        }
        XCTAssertEqual(parsed.headers["host"], "localhost:5199")
    }
}

final class AllowedTests: XCTestCase {
    private let port: UInt16 = 5199

    private func allowed(_ method: String, host: String?, origin: String? = nil) -> Bool {
        var headers: [String: String] = [:]
        headers["host"] = host
        headers["origin"] = origin
        return CoachHTTP.allowed(method: method, headers: headers, port: port)
    }

    func testEveryLoopbackNameWithThisPortIsAllowed() {
        for host in ["127.0.0.1:5199", "localhost:5199", "LOCALHOST:5199", "[::1]:5199"] {
            XCTAssertTrue(allowed("GET", host: host), host)
        }
    }

    func testAHostThatIsNotThisServerIsRefused() {
        for host in ["evil.example:5199", "127.0.0.1:5200", "127.0.0.1", "localhost",
                     "127.0.0.1:5199.evil.example", ""] {
            XCTAssertFalse(allowed("GET", host: host), host)
        }
        XCTAssertFalse(allowed("GET", host: nil))
    }

    func testAPostFromALocalPageIsAllowed() {
        for origin in ["http://127.0.0.1:47123", "http://localhost:5173", "https://localhost",
                       "http://[::1]:5199", "capacitor://localhost"] {
            XCTAssertTrue(allowed("POST", host: "127.0.0.1:5199", origin: origin), origin)
        }
    }

    func testAPostWithoutAnOriginIsRefused() {
        XCTAssertFalse(allowed("POST", host: "127.0.0.1:5199"))
    }

    func testAnyRequestFromAWebsiteIsRefused() {
        for method in ["GET", "POST"] {
            XCTAssertFalse(allowed(method, host: "127.0.0.1:5199", origin: "https://evil.example"), method)
            XCTAssertFalse(allowed(method, host: "127.0.0.1:5199", origin: "http://localhost.evil.example"), method)
        }
    }
}

final class RoutingTests: XCTestCase {
    func testTheCoachPrefixAndTheQueryAreDropped() {
        XCTAssertEqual(CoachHTTP.routePath("/coach/health?x=1"), "/health")
        XCTAssertEqual(CoachHTTP.routePath("/ask"), "/ask")
        XCTAssertEqual(CoachHTTP.routePath("/coachella.png"), "/coachella.png")
    }
}

final class StaticFileTests: XCTestCase {
    private let root = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("gnomus-web")

    func testTheRootServesIndexHtml() {
        XCTAssertEqual(CoachHTTP.staticFile(root: root, path: "/")?.lastPathComponent, "index.html")
    }

    func testAFileInsideTheRootIsServed() {
        XCTAssertEqual(CoachHTTP.staticFile(root: root, path: "/assets/app.js"),
                       root.appendingPathComponent("assets/app.js").standardizedFileURL)
    }

    func testPathsThatResolveOutsideTheRootAreRefused() {
        for path in ["/../secret.txt", "/assets/../../secret.txt", "/%2e%2e/secret.txt", "/..%2Fsecret.txt", "/.."] {
            XCTAssertNil(CoachHTTP.staticFile(root: root, path: path), path)
        }
    }

    func testASiblingFolderSharingTheRootsNameIsOutsideIt() {
        XCTAssertNil(CoachHTTP.staticFile(root: root, path: "/../gnomus-web-other/index.html"))
    }

    func testTheWebBuildsFileTypesHaveTheirMimeTypes() {
        let types = ["a.woff2": "font/woff2", "a.webmanifest": "application/manifest+json",
                     "a.TXT": "text/plain; charset=utf-8", "a.html": "text/html; charset=utf-8",
                     "a.unknown": "application/octet-stream"]
        for (name, type) in types {
            XCTAssertEqual(CoachHTTP.mimeType(of: URL(fileURLWithPath: name)), type, name)
        }
    }
}
