# gnomus chess: guide for coding agents

3D chess (three.js + Vite) for the browser, a macOS app, and iOS/Android via Capacitor, plus terminal
ports in Python, Go, Rust, C# and C++. The opponent can be the built-in engine, a friend, the on-device
Gnomus AI coach (Apple Intelligence, macOS), or any AI coding agent CLI the user is signed in to.
Public repo: github.com/agentic-work/gnomuschess. MIT. No third-party dependencies beyond package.json.

## Areas (each folder's AGENTS.md has layout, commands and landmines)

| Area | Folder | Guide |
|---|---|---|
| Web game, agent bridge, JS tests | `src/`, `server/`, `test/` | [src/AGENTS.md](src/AGENTS.md) |
| macOS app and coach bridge (Swift), build scripts | `native/`, `scripts/` | [native/AGENTS.md](native/AGENTS.md) |
| Python port | `ports/python/` | [ports/python/AGENTS.md](ports/python/AGENTS.md) |
| Go port | `ports/go/` | [ports/go/AGENTS.md](ports/go/AGENTS.md) |
| Rust port | `ports/rust/` | [ports/rust/AGENTS.md](ports/rust/AGENTS.md) |
| C# port | `ports/csharp/` | [ports/csharp/AGENTS.md](ports/csharp/AGENTS.md) |
| C++ port | `ports/cpp/` | [ports/cpp/AGENTS.md](ports/cpp/AGENTS.md) |
| CI (GitHub-hosted: Linux, macOS, Windows) | `.github/workflows/` | [ci.yml](.github/workflows/ci.yml) |

`ios/` and `android/` are generated Capacitor projects; `build/` and `dist/` are build output.

## Shared contracts (change them in every place at once, or not at all)

- **`ports/SPEC.md`**: CLI flags, perft table, engine rules, agent prompt, parsing and the exact
  output strings; **`ports/fen-cases.txt`**: the strict FEN check as cases. `src/chess.js` and `src/ai.js` are
  the reference implementation.
- **Agent table in `server/agents.js`**: ids, display names, argv, auth markers, "inside" env vars.
  It must match the SPEC table and every port's copy of it.
- **Bridge security (`server/bridge.js`, pinned by `test/bridge.test.js`)**: loopback by default;
  without a token only a local Host and local origins are allowed; `--lan` needs the per-run pairing token;
  JSON-only POSTs; one agent run at a time; static files never escape the web root; bad input never
  crashes it. The Swift coach server
  (`native/CoachServer.swift`, rules in `native/CoachHTTP.swift` with tests) binds 127.0.0.1 only, checks Host
  and Origin the way the bridge does in loopback mode and has the same path-traversal guard.
- **Agent spawn**: the prompt is one argv element, never passed through a shell; stdin is /dev/null; the
  CLI runs in a new empty temp directory (it must never see this repo's files) without `CLAUDECODE`.
  Agent moves are only played if they match a legal move; otherwise retry once, then the engine plays.
- **Engine**: never add random noise to scores; pick at random only among exact ties.
  `--bestmove D "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1"` must print `a1a8` for D = 1, 2, 3.

## Rules for changes

- Behaviour changes need a failing test first (red, then green). Refactors keep existing tests green.
- Run the checks for every area you touch and read the output before saying it passes.
- Never run a real AI agent CLI (claude, codex, gemini) from tests or scripts: use fakes.
- Never run `npm run release` (signs and notarizes).

## Checks

The commands for every language (tests with their coverage floors, lint, types, mutation) are in
[docs/ENGINEERING.md](docs/ENGINEERING.md#commands); CI runs the same ones (`.github/workflows/ci.yml`). Run them
from the repository root. The C# port targets .NET 10 (LTS) and rolls forward to newer runtimes; if the SDK is not
on the default path, set `DOTNET_ROOT` (for example `$(brew --prefix dotnet)/libexec` on Homebrew).
Tests that list agents clear `CLAUDECODE`, because running inside an agent changes `--agents`.
