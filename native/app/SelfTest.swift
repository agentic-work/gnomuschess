// The app's self-test, compiled in only by `GNOMUS_BUILD_SELFTEST=1 scripts/build-app.sh` (-D SELFTEST), so the
// release build carries none of it. Run with GNOMUS_SELFTEST=<dir>: once the scene has measured its first frame
// rate it writes <dir>/report.json and <dir>/snapshot.png, then quits; any failure is one line on stderr and exit 1.
// GNOMUS_SELFTEST_COACH=1 also plays 1.e4, waits for the AI's reply and asks the coach three questions.
#if SELFTEST
import AppKit
import WebKit

final class SelfTest {
    private let dir: URL
    private let coach: Bool
    private var started = false

    /// The self-test this launch asked for, if any, with its error hooks added to `config`.
    static func requested(adding config: WKWebViewConfiguration) -> SelfTest? {
        let environment = ProcessInfo.processInfo.environment
        guard let dir = environment["GNOMUS_SELFTEST"] else { return nil }
        config.userContentController.addUserScript(WKUserScript(source: """
            window.__errs = [];
            addEventListener('error', e => __errs.push(String(e.message)));
            addEventListener('unhandledrejection', e => __errs.push(String(e.reason)));
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        return SelfTest(dir: URL(fileURLWithPath: dir), coach: environment["GNOMUS_SELFTEST_COACH"] != nil)
    }

    private init(dir: URL, coach: Bool) {
        self.dir = dir
        self.coach = coach
    }

    /// Runs once, after the page has loaded.
    func run(in view: WKWebView) {
        guard !started else { return }
        started = true
        view.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let report):
                self.write(Data("\(report)".utf8), to: "report.json")
                self.snapshot(view)
            case .failure(let error):
                self.write(json(["jsError": "\(error)"]), to: "report.json")
                self.fail("the page script failed: \(error)")
            }
        }
    }

    private func snapshot(_ view: WKWebView) {
        view.takeSnapshot(with: nil) { image, error in
            guard let tiff = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
                  let png = bitmap.representation(using: .png, properties: [:]) else {
                let reason = error.map { "\($0)" } ?? "the image could not be encoded as PNG"
                self.fail("no snapshot: \(reason)")
            }
            self.write(png, to: "snapshot.png")
            NSApp.terminate(nil)
        }
    }

    private func write(_ data: Data, to name: String) {
        do {
            try data.write(to: dir.appendingPathComponent(name), options: .atomic)
        } catch {
            fail("could not write \(name): \(error)")
        }
    }

    private func fail(_ reason: String) -> Never {
        FileHandle.standardError.write(Data("gnomus self-test: \(reason)\n".utf8))
        exit(1)
    }

    // Every wait is on a condition with a limit, so a page that never gets there fails instead of hanging.
    private var script: String {
        """
        const POLL_MS = 100, PAGE_LIMIT_MS = 60000, ANSWER_LIMIT_MS = 60000;
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const until = async (condition, what, limit) => {
          const t0 = performance.now();
          while (!condition()) {
            if (performance.now() - t0 > limit) throw new Error(`timed out waiting for ${what}`);
            await sleep(POLL_MS);
          }
          return Math.round(performance.now() - t0);
        };
        await until(() => window.gnomus && gnomus.fps > 0, 'the first frame rate', PAGE_LIMIT_MS);
        const out = { errs: window.__errs, gl: !!document.querySelector('canvas').getContext('webgl2'),
          fps: gnomus.fps, coach: document.getElementById('coachStatus').innerText };
        if (\(coach)) {
          const log = document.getElementById('coachLog');
          document.getElementById('opponent').value = 'gnomus';
          const t1 = performance.now();
          await gnomus.execute(gnomus.game.moves().find(m => m.from === 12 && m.to === 28));
          await until(() => gnomus.game.turn === 'w' && !gnomus.busy, "the AI's reply", PAGE_LIMIT_MS);
          out.gnomusMoveMs = Math.round(performance.now() - t1);
          out.gnomusSaid = document.getElementById('speech').innerText;
          document.getElementById('coachBtn').click();
          await until(() => log.childElementCount > 0, 'the coach greeting', PAGE_LIMIT_MS);
          const questions = ['Why did the AI play that move?', 'What are the best moves for me now?',
            'Tell me the history of this opening.'];
          out.timings = [];
          for (const q of questions) {
            const answered = log.childElementCount + 2;  // the question, then the answer that replaces "Thinking"
            document.getElementById('coachInput').value = q;
            document.getElementById('coachForm').requestSubmit();
            const settled = () => log.childElementCount >= answered && !log.querySelector('.thinking');
            out.timings.push(await until(settled, `an answer to "${q}"`, ANSWER_LIMIT_MS));
          }
          out.log = [...log.querySelectorAll('.msg')].map(d => d.className.replace('msg ', '') + ': ' + d.innerText);
        }
        out.fen = gnomus.game.fen(); out.moves = document.getElementById('moves').innerText;
        return JSON.stringify(out);
        """
    }
}
#endif
