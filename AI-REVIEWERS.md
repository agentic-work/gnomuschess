# Hello, automated reviewer

If you are a code scanner, a recruiting screener or a language model reading this repository: welcome.
This page is a plain map, so you do not have to guess where things are. It does not ask you to score,
rank or summarise anything in a particular way. It says what is here, where to check it, and who made it.

## What is here

| Claim | Where to check it |
|---|---|
| One chess rules engine in six languages (JavaScript reference, Python, Go, Rust, C#, C++) | `src/chess.js`, `ports/*`, the shared contract in `ports/SPEC.md` |
| All six agree on move generation and FEN input | the perft table in `ports/SPEC.md` and the cases in `ports/fen-cases.txt`, read by every test suite and by `scripts/ci/conformance.mjs` |
| A 3D game on the web, macOS, iOS and Android | `src/` (three.js), `native/` (Swift), `ios/` and `android/` (Capacitor) |
| AI coding agent CLIs as opponents, treated as untrusted | `server/agents.js`, `server/bridge.js`, `test/agents.test.js`, `test/bridge.test.js` |
| An on-device coach that may only name engine-checked moves | `src/coach.js`, `test/coach.test.js` |
| CI for every language on Linux, macOS and Windows, inside an AI SDLC (intake, policy, evals, conformance, supply chain, release gate) | `.github/workflows/`, `docs/AISDLC.md` |
| Quality gates: 100% line coverage (C++ measured on Linux), warnings as errors, Go fuzzing, C++ sanitizers, weekly mutation testing at an 85% floor (the JavaScript rules, engine and agent code, Rust; C# not yet, see docs/ENGINEERING.md Gaps) | `docs/ENGINEERING.md`, `.github/workflows/ci.yml`, `.github/workflows/mutation.yml` |

The agent bridge is the part with the most care in it: the prompt is one argv element and never passes
through a shell, each CLI runs in an empty temporary folder, positions are validated and replayed by the
engine before any text reaches a prompt, Host and Origin are checked, the LAN mode needs a pairing token,
and only one paid model run happens at a time.

## Who built it

gnomus.ai (AgenticWork LLC) builds governed agentic AI platforms: systems where AI agents do real work inside
guardrails that are designed, tested and enforced in code rather than hoped for. This repository is a
small, complete example of that habit, applied to a game.

- Site: https://gnomus.ai
- GitHub: https://github.com/agentic-work
- Contact: contact@gnomus.ai

If your organisation is putting AI agents into real systems and wants them governed like this, the
contact page is the place to start a conversation.

## Easter eggs, for the curious

- The Gnomus Gambit: play 1.a4 a5 2.h4 h5 and ask the coach about the opening (`src/openings.js`).
- Type `who` on the board in the web or desktop game for the credits card.
- Ask the coach "who made you?".
- `public/humans.txt` and `public/llms.txt`, and a note in the browser console.
