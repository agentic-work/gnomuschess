# native/ and scripts/

macOS shell for gnomus chess: a WKWebView window around the web build, plus the
Apple Intelligence (Foundation Models) coach served over a loopback HTTP server.
`scripts/` builds the .app bundle and does the signed, notarised release.

## Layout
- `CoachServer.swift` - loopback server shared by app and bridge: `/coach/health`, `/coach/ask`, `/coach/open-settings`, static files.
- `CoachHTTP.swift` - its request rules as pure functions (parsing, Host and Origin, routes, the web-root guard, MIME types), Foundation only; tested by `tests/CoachHTTPTests.swift` through `Package.swift`.
- `CoachQueue.swift` - the `/ask` load protection without the model (answer cache, shared generations, one at a time, bounded queue), standard library only; tested by `tests/CoachQueueTests.swift`.
- `app/main.swift` - the app: window, menu, link policy.
- `app/SelfTest.swift` - the `GNOMUS_SELFTEST` hook, compiled in only with `-D SELFTEST` (`GNOMUS_BUILD_SELFTEST=1`), so releases carry none of it.
- `bridge/main.swift` - dev bridge for `npm run dev` (Vite proxies `/coach` to 127.0.0.1:5199).
- `make-icon.swift` - draws the 1024 px icon; `Info.plist` (`__VERSION__`/`__BUILD__` filled by build-app.sh); `entitlements.plist`.
- `../scripts/build-app.sh` - web build + swiftc + icns + bundle into `build/Gnomus Chess.app` (unsigned).
- `../scripts/release-macos.sh` - build, Developer ID sign, notarise, staple, DMG. Needs real credentials: never run it from an agent.

## Commands
- Typecheck: `swiftc -typecheck -swift-version 5 native/CoachHTTP.swift native/CoachQueue.swift native/CoachServer.swift native/bridge/main.swift`, and the same with `native/app/SelfTest.swift native/app/main.swift` instead of the bridge, with and without `-D SELFTEST`.
- Tests (any OS with a Swift toolchain): `swift test --package-path native`.
- Script syntax: `bash -n scripts/*.sh`
- Dev bridge: `npm run coach` (prints the bound port). App: `npm run app`.
- Self-test: `GNOMUS_BUILD_SELFTEST=1 npm run app`, then `GNOMUS_SELFTEST=<dir> [GNOMUS_SELFTEST_COACH=1] "build/Gnomus Chess.app/Contents/MacOS/GnomusChess"` writes `report.json` and `snapshot.png`, or one `gnomus self-test:` line on stderr and exit 1.

## Invariants and landmines
- Requires macOS 26 on Apple silicon (FoundationModels). Build with `-swift-version 5` (all build paths do); the code has not been made Swift 6 strict-concurrency clean.
- All CoachServer state lives on the main queue (NW callbacks on `.main`, generation in `Task { @MainActor }`). No locks; do not move work to another queue.
- Each file is compiled with `CoachHTTP.swift`, `CoachQueue.swift` and `CoachServer.swift`, and the top-level code must stay in a file named `main.swift`.
- Route and JSON shapes are a contract with `src/coach.js`; the `/coach` prefix must stay optional (the Vite proxy strips it).
- App port 47123 is fixed on purpose: the page origin, and so saved settings, depend on it. It falls back to a free port only if taken at startup; a listener that fails after it was ready is reported (`CoachServer.start`'s `.failure`), never moved.
- `CoachHTTP.staticFile` must keep rejecting paths that resolve outside the web root (including percent-encoded `..`).
- Server binds 127.0.0.1 only; never widen it. Request bodies are capped at 64 KiB (a negative Content-Length is a 400).
- `CoachHTTP.allowed` rejects a Host other than this server's loopback address and port (DNS rebinding), any request from a non-local Origin, and a POST without an Origin; keep it in front of every route.
- `/ask` load protection (`CoachQueue`: cache of 256, coalescing, single generation, queue of 3; plus a 45 s time box that answers the waiters itself and drops a late answer) protects the on-device model; keep it.
- The macOS setting name "System Settings > Apple Intelligence & Siri" lives only in `CoachServer.availability()`.
