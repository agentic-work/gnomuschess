# AI SDLC

gnomus chess is built with AI coding agents, and it runs AI agents as opponents. Both facts get the same treatment:
the agent is useful, and nothing it produces is trusted until a gate has checked it. Every pull request and every
push to `main` runs these stages (`.github/workflows/aisdlc.yml`, which calls `ci.yml` as stage 5).
[ENGINEERING.md](ENGINEERING.md) has the standards behind them and the commands to run each one locally.

| Stage | Gate | Why |
|---|---|---|
| 1 Intake | The PR description states **Intent**, **AI assistance**, **Risk** and **Test evidence** (`scripts/ci/check-pr.mjs`, in `intake.yml`, which also runs alone when the description is edited). | A change record a reviewer can hold the change against, including what an agent wrote. |
| 2 Policy | Text for AI readers states facts and gives no instructions; no zero-width, bidi or Unicode tag characters in any file (`scripts/ci/check-agent-content.mjs`). gitleaks over the full history. | The repo talks to scanning agents on purpose; it never tries to steer them, and nothing is hidden from people. |
| 3 Evals | A corpus of hostile model replies (injection, shell metacharacters, fake system turns, illegal moves, huge and binary replies) against the move parser, the prompt builder and replay (`evals/`). | An opponent's reply is untrusted input. The only possible outcomes are one legal move or the engine playing. |
| 4 Conformance | The JavaScript reference, Python, Go, Rust, C++ and C# must print the perft counts of the five positions in `ports/SPEC.md`, give every case in `ports/fen-cases.txt` its verdict, refuse the same command lines, print identical `--about` text, play the same scripted games with the pinned in-game lines, treat one shared fake agent the same way, report a closed stdout the same way and write cleanly to one pipe shared by stdout and stderr, on Linux, macOS and Windows (`scripts/ci/conformance.mjs`). | Six implementations of one spec (`ports/SPEC.md`) stay one engine. |
| 5 Build, test and quality | Every language on Linux, macOS and Windows, each test run held to its coverage floor (100% of lines, statements in Go, for JavaScript, Python, Go, Rust and C# on every OS and for C++ on Linux; Swift tests have no floor); lint, format, type and static-analysis checks with warnings as errors; Go fuzzing; C++ under AddressSanitizer and UndefinedBehaviorSanitizer; web build; Android APK; macOS Swift and the iOS simulator build (`ci.yml`). | It works everywhere it claims to, and the tests reach every line they claim to. |
| 5 Supply chain | `npm audit` for shipped dependencies, npm registry signatures, every lockfile entry from registry.npmjs.org with sha512 integrity, dependency review on PRs, an SPDX SBOM per run. On `main`, signed build provenance for the web build. Python tools install hash-pinned; Cargo, Go and NuGet restore from their lock files. | What ships is known, pinned and traceable to the commit that built it. |
| 6 Release gate | One job that fails unless every stage passed. | One check to require on `main`. |

Outside the gate, CodeQL scans JavaScript, Python, Go, C#, C++ and the workflows on every change and weekly, and a
weekly mutation run (`mutation.yml`) breaks below a mutation score of 85% for the JavaScript rules, engine,
agent runner and bridge client, and for the Rust and C# ports.

Workflows run with `persist-credentials: false`, on GitHub-hosted runners only, and every action is pinned to a
full commit SHA. Every job's token is read-only except two: CodeQL's analyze job holds `security-events: write` to
upload its results, and the provenance job holds `id-token` and `attestations` write, and runs no repository or npm
code: it attests an archive built by an unprivileged job.
