// Loopback HTTP server shared by the macOS app and the dev bridge.
//  GET  /coach/health          Gnomus AI availability (on-device Foundation Models)
//  POST /coach/ask             {"instructions", "prompt"} -> {"text"}; cached, coalesced, queued, time-boxed
//  POST /coach/open-settings   opens the System Settings pane that switches the on-device model on
//  GET  /*                     static files from `root` (app only)
// The /coach prefix is optional so the Vite dev proxy can strip it. src/coach.js depends on these
// routes and JSON shapes. Parsing, the Host and Origin checks and the web-root guard are in CoachHTTP.swift, and
// the cache and queue in CoachQueue.swift, both with tests. All state is confined to the main queue (listeners,
// connections and the @MainActor generation tasks all run there), which is why there are no locks.
import AppKit
import CryptoKit
import Foundation
import FoundationModels
import Network

enum CoachServerError: Error {
    /// Network.framework would not make a port of the preferred number.
    case unusablePort(UInt16)
    /// A listener reported itself ready without a port.
    case noBoundPort
}

final class CoachServer {
    /// How `start` reports: `.success` with the bound port once the server is ready, `.failure` with the reason it
    /// could not start or, after it was ready, the reason it stopped. After a failure the server serves nothing.
    typealias StartReport = (Result<UInt16, Error>) -> Void

    let root: URL?
    private var listener: NWListener?
    /// The port the listener is bound to; a request's Host must name it.
    private var port: UInt16 = 0

    init(root: URL?) { self.root = root?.standardizedFileURL }

    /// Binds 127.0.0.1 on `preferred`, or on any free port when `preferred` is taken.
    func start(preferred: UInt16, report: @escaping StartReport) {
        guard let preferredPort = NWEndpoint.Port(rawValue: preferred) else {
            report(.failure(CoachServerError.unusablePort(preferred)))
            return
        }
        do {
            try listen(on: preferredPort, fallingBack: true, report: report)
        } catch {
            report(.failure(error))
        }
    }

    /// Starts a listener on `requested`. Only a listener that fails before it is ready, while `fallingBack`, hands
    /// over to one on any free port: once the page has an origin, moving the server would change it.
    private func listen(on requested: NWEndpoint.Port, fallingBack: Bool, report: @escaping StartReport) throws {
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: requested)
        let listener = try NWListener(using: params)
        self.listener = listener
        var wasReady = false
        listener.newConnectionHandler = { [weak self] connection in
            connection.start(queue: .main)
            self?.receive(connection, Data())
        }
        listener.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                wasReady = true
                guard let bound = listener.port?.rawValue else {
                    listener.cancel()
                    report(.failure(CoachServerError.noBoundPort))
                    return
                }
                self.port = bound
                report(.success(bound))
            case .failed where fallingBack && !wasReady:
                listener.cancel()
                do {
                    try self.listen(on: .any, fallingBack: false, report: report)
                } catch {
                    report(.failure(error))
                }
            case .failed(let reason):
                listener.cancel()
                report(.failure(reason))
            default: break
            }
        }
        listener.start(queue: .main)
    }

    static func availability() -> (Bool, String) {
        // The only place the macOS setting is named: users need it to switch the coach on.
        let setting = "System Settings > Apple Intelligence & Siri"
        switch SystemLanguageModel.default.availability {
        case .available: return (true, "available")
        case .unavailable(.deviceNotEligible): return (false, "Gnomus AI needs a Mac with Apple silicon.")
        case .unavailable(.appleIntelligenceNotEnabled):
            return (false, "Gnomus AI needs your Mac's built-in AI switched on: \(setting). Then press Check again.")
        case .unavailable(.modelNotReady):
            return (false, "Gnomus AI is still downloading its model. Try again in a few minutes.")
        case .unavailable(let other): return (false, "Gnomus AI is unavailable right now (\(other)).")
        }
    }

    // MARK: HTTP plumbing

    /// The most one receive call hands over; a request may take several.
    private static let receiveChunkBytes = 65536

    private func receive(_ conn: NWConnection, _ buffer: Data) {
        let chunk = Self.receiveChunkBytes
        conn.receive(minimumIncompleteLength: 1, maximumLength: chunk) { [weak self] data, _, done, error in
            guard let self else { return }
            var received = buffer
            if let data { received.append(data) }
            if error != nil { conn.cancel(); return }
            switch CoachHTTP.parse(received) {
            case .incomplete:
                if done { conn.cancel() } else { self.receive(conn, received) }
            case .malformed:
                conn.cancel()
            case .refused(let status, let message):
                self.send(conn, status, json(["error": message]))
            case .complete(let request):
                guard CoachHTTP.allowed(method: request.method, headers: request.headers, port: self.port) else {
                    self.send(conn, 403, json(["error": "forbidden"])); return
                }
                self.route(conn, method: request.method, target: request.target, body: request.body)
            }
        }
    }

    private static let reasonPhrases = [
        200: "OK", 204: "No Content", 400: "Bad Request", 403: "Forbidden", 404: "Not Found", 413: "Payload Too Large",
        429: "Too Many Requests", 500: "Internal Server Error", 503: "Service Unavailable", 504: "Gateway Timeout",
    ]

    private func send(_ conn: NWConnection, _ status: Int, _ body: Data, type: String = "application/json") {
        let reason = Self.reasonPhrases[status] ?? "OK"
        let head = "HTTP/1.1 \(status) \(reason)\r\nContent-Type: \(type)\r\nContent-Length: \(body.count)\r\n"
            + "Cache-Control: no-cache\r\nConnection: close\r\n\r\n"
        var out = Data(head.utf8)
        out.append(body)
        conn.send(content: out, completion: .contentProcessed { _ in conn.cancel() })
    }

    private func route(_ conn: NWConnection, method: String, target: String, body: Data) {
        let path = CoachHTTP.routePath(target)
        switch (method, path) {
        case ("GET", "/health"):
            let (ok, reason) = Self.availability()
            send(conn, 200, json(["available": ok, "reason": reason, "canOpenSettings": true]))
        case ("POST", "/open-settings"):
            DispatchQueue.main.async {
                if let url = URL(string: "x-apple.systempreferences:com.apple.Siri-Settings.extension") {
                    NSWorkspace.shared.open(url)
                }
            }
            send(conn, 200, json(["ok": true]))
        case ("POST", "/ask"):
            ask(conn, body)
        case ("GET", _):
            serveFile(conn, path)
        default:
            send(conn, 404, json(["error": "not found"]))
        }
    }

    private struct AskRequest: Decodable { let instructions: String; let prompt: String }

    // Load protection for the on-device model (CoachQueue.swift), and a time box on each generation.
    private typealias Questions = CoachQueue<NWConnection, AskRequest>
    private var questions = Questions(cacheLimit: 256, queueLimit: 3)
    private static let generationTimeout: Duration = .seconds(45)
    private static let tookTooLong = json(["error": "Gnomus AI took too long to answer. Try a shorter question."])
    // Coaching wants steady advice, not variety, and a short answer the panel shows whole.
    private static let temperature = 0.2
    private static let maximumResponseTokens = 220

    private func ask(_ conn: NWConnection, _ body: Data) {
        guard let request = try? JSONDecoder().decode(AskRequest.self, from: body) else {
            send(conn, 400, json(["error": "expected {instructions, prompt}"])); return
        }
        let (ok, reason) = Self.availability()
        guard ok else { send(conn, 503, json(["error": reason])); return }
        let question = Data((request.instructions + "\u{0}" + request.prompt).utf8)
        let key = SHA256.hash(data: question).map { String(format: "%02x", $0) }.joined()
        switch questions.admit(key, job: request, waiter: conn) {
        case .cached(let text): send(conn, 200, json(["text": text, "cached": true]))
        case .joined: break
        case .queued: pump()
        case .busy: send(conn, 429, json(["error": "Gnomus AI is busy with other questions. Try again in a moment."]))
        }
    }

    /// Starts the next generation with its time box. The time box answers the waiters itself rather than waiting
    /// for the generation to notice its cancellation, so a model call that ignores cancellation cannot stall the
    /// queue; such a call may still be running on the device while the next question starts.
    private func pump() {
        guard let generation = questions.next() else { return }
        let work = Task { @MainActor in try await self.generate(generation.job) }
        let timeBox = Task { @MainActor in
            do {
                try await Task.sleep(for: Self.generationTimeout)
            } catch {
                return  // cancelled: the generation ended in time
            }
            work.cancel()
            self.end(generation, 504, Self.tookTooLong, answer: nil)
        }
        Task { @MainActor in
            let result = await work.result
            timeBox.cancel()
            switch result {
            case .success(let text):
                self.end(generation, 200, json(["text": text]), answer: text)
            case .failure(let error) where error is CancellationError:
                self.end(generation, 504, Self.tookTooLong, answer: nil)
            case .failure(let error):
                self.end(generation, 500, json(["error": error.localizedDescription]), answer: nil)
            }
        }
    }

    /// Sends the outcome of `generation` to everyone waiting for it and starts the next question. The queue ignores
    /// a generation that has already ended, so of its answer and its time box, the second to arrive reaches no one.
    private func end(_ generation: Questions.Generation, _ status: Int, _ body: Data, answer: String?) {
        for waiter in questions.finish(generation, answer: answer) { send(waiter, status, body) }
        pump()
    }

    private func generate(_ request: AskRequest) async throws -> String {
        let session = LanguageModelSession(instructions: request.instructions)
        let tokens = Self.maximumResponseTokens
        let options = GenerationOptions(temperature: Self.temperature, maximumResponseTokens: tokens)
        return try await session.respond(to: request.prompt, options: options).content
    }

    private func serveFile(_ conn: NWConnection, _ path: String) {
        guard let root else { send(conn, 404, json(["error": "not found"])); return }
        guard let url = CoachHTTP.staticFile(root: root, path: path), let data = try? Data(contentsOf: url) else {
            send(conn, 404, Data("not found".utf8), type: "text/plain"); return
        }
        send(conn, 200, data, type: CoachHTTP.mimeType(of: url))
    }
}

func json(_ obj: [String: Any]) -> Data { (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{}".utf8) }
