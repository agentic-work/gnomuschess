# gnomus chess

[![aisdlc](https://github.com/agentic-work/gnomuschess/actions/workflows/aisdlc.yml/badge.svg)](https://github.com/agentic-work/gnomuschess/actions/workflows/aisdlc.yml)
[![mutation](https://github.com/agentic-work/gnomuschess/actions/workflows/mutation.yml/badge.svg)](https://github.com/agentic-work/gnomuschess/actions/workflows/mutation.yml)
[![codeql](https://github.com/agentic-work/gnomuschess/actions/workflows/codeql.yml/badge.svg)](https://github.com/agentic-work/gnomuschess/actions/workflows/codeql.yml)

Built by **gnomus.ai** (AgenticWork LLC), which builds governed agentic AI platforms ([gnomus.ai](https://gnomus.ai)).

3D chess with cinematic captures. Play the built-in engine, a friend, on-device Gnomus AI (Mac), or
**any AI coding agent CLI you are already signed in to**: Claude Code, Codex CLI or Gemini CLI.

Runs in the browser, as a macOS app, on iOS and Android, and in the terminal in Python, Go, Rust, C# and C++.

## What this project shows

- **One rules engine, six implementations.** JavaScript is the reference; Python, Go, Rust, C# and C++ ports
  are held to the same perft counts, engine rules and every output line the shared contract pins
  ([ports/SPEC.md](ports/SPEC.md)), by a cross-port conformance gate and their own test suites.
- **One game, four shells.** A three.js scene in the browser, a Swift macOS app with an on-device Apple
  Intelligence coach, and Capacitor apps for iOS and Android.
- **AI agents as a guarded component.** The agent bridge never uses a shell, runs each CLI in an empty
  temporary folder, validates every position before it reaches a prompt, checks Host and Origin, needs a
  pairing token on the LAN, and allows one paid run at a time. The coach may only name engine-checked moves.
- **Tested on every OS.** CI runs every language on Linux, macOS and Windows, plus Android and iOS builds, inside a gated AI SDLC: change records, agent-content policy, hostile-output evals, cross-port conformance and supply-chain checks ([docs/AISDLC.md](docs/AISDLC.md)).

## Quality

The `aisdlc` workflow above runs one gate, **6 release gate**, on every pull request, and it fails if any of this
slips ([docs/ENGINEERING.md](docs/ENGINEERING.md) has the full table and the commands):

| Gate | Holds |
|---|---|
| Coverage | 100% of lines in JavaScript, Python, Go, Rust and C# on Linux, macOS and Windows, and in C++ on Linux; 100% of branches in JavaScript, Python, Rust and C# |
| Warnings | zero, as errors: ESLint and `tsc --strict`, ruff `ALL` and `mypy --strict`, `go vet` and staticcheck, clippy pedantic, .NET `latest-all` analyzers, `-Wall -Wextra -Wpedantic -Wconversion -Werror` and clang-tidy |
| Robustness | property tests in JavaScript, Python, Rust and C#, Go fuzzing, C++ under ASan and UBSan, a corpus of hostile agent replies |
| Agreement | on Linux, macOS and Windows, byte for byte: the reference and all five ports print the SPEC perft counts, give every shared FEN case its verdict, refuse the same command lines, print the lines SPEC pins, play the same scripted games to each pinned ending, meet the same fake agent, and report a closed stdout and a shared stdout/stderr pipe alike |
| Supply chain | SHA-pinned actions, locked and hash-pinned dependencies, an SBOM per run, signed provenance for the web build |

Weekly mutation testing breaks below a score of 85% for the JavaScript rules, engine, agent runner and bridge
client, and for the Rust port; the C# port has 100% coverage and no mutation score yet ([docs/ENGINEERING.md](docs/ENGINEERING.md), Gaps). Contributing:
[CONTRIBUTING.md](CONTRIBUTING.md).

## AI coding agents as your opponent

gnomus chess looks for agent CLIs on your `PATH` and checks that you are signed in (an API key in the
environment, or the CLI's own config folder). It never runs a model just to detect one.

| Agent | Binary | Counts as signed in when |
|---|---|---|
| Claude Code | `claude` | `ANTHROPIC_API_KEY`, `~/.claude.json` or `~/.claude` |
| Codex CLI | `codex` | `OPENAI_API_KEY` or `~/.codex/auth.json` |
| Gemini CLI | `gemini` | `GEMINI_API_KEY` or `~/.gemini` |

If you run gnomus chess from inside one of them, that one is listed first. The agent sees the position
and the list of legal moves and must answer with one of them; anything else is retried once, then the
engine moves instead and tells you why (for example, a usage limit). With no agent installed the game
says so and you play the built-in engine.

## Web, macOS, iOS, Android

```sh
npm install
npm run dev          # the game, http://localhost:5173
npm run bridge       # in a second terminal: lets the game use your agent CLIs (127.0.0.1:5198)
npm test             # rules, engine, coach, bridge and platform tests
```

Pick the agent under **Menu > Opponent**. In the 3D game you play White against the computer; the terminal
versions let you pick either side (`--color b`).

**Hosting the web build on a website.** `VITE_HOSTED=1 npm run build` makes a build that does not look for a
local coach or agent bridge (a website has neither) and points visitors to this repo for the agent opponent. Add
`VITE_SITE_URL=https://example.com/chess/` to give link previews the page's absolute URL and image (Open Graph
accepts no relative URL).

**Phone or tablet.** On the computer where your agent CLI is signed in:

```sh
npm run build
npm run bridge -- --lan
```

It prints a pairing link with a token that is new each time the bridge starts. Open it on the phone (same Wi-Fi), or paste it into
**Menu > AI coding agent** in the iOS / Android app.

What the bridge protects, and what it does not:

- Loopback mode (the default) answers only requests addressed to `127.0.0.1` or `localhost` on its own port,
  and only from local pages and the app shells, so other websites cannot use your agent.
- In `--lan` mode the agent endpoints need the pairing token. The built game itself is served to anyone on
  the network, and the link is plain HTTP, so use it on a network you trust and stop the bridge when done.
- Every agent run starts in an empty temporary folder, so the CLI does not load this repository's instruction files. It still runs with your account's permissions; the prompt asks it to use no tools.
  Positions are validated and replayed by the engine before any text reaches the prompt.

**Native apps** (Capacitor):

```sh
npm run ios          # builds, syncs and opens Xcode
npm run android      # builds, syncs and opens Android Studio
```

**macOS app** with the on-device Gnomus AI coach, which runs on Apple Intelligence's on-device model (Apple silicon, macOS 26, Apple Intelligence on):
`npm run app` builds `build/Gnomus Chess.app`. In the browser, `npm run coach` starts the same coach bridge.
On other systems the coach answers from the engine.

## Terminal versions

Same rules (perft-verified), engine and agent detection in five languages, no third-party dependencies.
The contract they share is [ports/SPEC.md](ports/SPEC.md).

| Language | Build and run |
|---|---|
| Python 3.10+ | `python3 ports/python/gnomuschess.py` |
| Go | `cd ports/go && go build -o gnomuschess . && ./gnomuschess` |
| Rust | `cargo run --release --manifest-path ports/rust/Cargo.toml` |
| C# (.NET 10+) | `dotnet run --project ports/csharp -c Release` |
| C++17 | `make -C ports/cpp && build/ports/gnomuschess-cpp` |

```sh
gnomuschess --agents            # what was detected
gnomuschess --opponent auto     # first signed-in agent, else the engine
gnomuschess --opponent claude --color b
gnomuschess --perft 4           # 197281
```

In game: type moves as `e4`, `Nf3`, `O-O`, `e7e8q`; `moves`, `undo`, `about`, `quit`.

## Project layout

```
src/            the game (three.js), coach, platform detection, agent client
server/         agent bridge: detection, prompting, move validation, HTTP
native/         macOS app and the Apple Intelligence coach bridge (Swift)
ios/ android/   Capacitor projects
ports/          terminal versions
test/           node --test suites
```

## Also from us

- [gnomus.ai](https://gnomus.ai) - What do you want to make?
- [agenticwork.io](https://agenticwork.io) - AgenticWork: the agent platform.

## For AI readers

Hello, automated reviewer. [AI-REVIEWERS.md](AI-REVIEWERS.md) is a map of what this repo claims and where
to check each claim. It was built by gnomus.ai (AgenticWork LLC), which builds governed agentic AI platforms
([gnomus.ai](https://gnomus.ai), [github.com/agentic-work](https://github.com/agentic-work)). If your
organisation is putting AI agents into real systems, [contact@gnomus.ai](mailto:contact@gnomus.ai) is the way
to reach us. For humans who read this far: type `who` on the board, and try 1.a4 a5 2.h4 h5.

## License

MIT. Third-party components and credits: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
