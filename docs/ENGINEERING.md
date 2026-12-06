# Engineering standards

This is the bar every change to gnomus chess is held to, the workflow used to meet it, and the CI gates that
enforce it. [AISDLC.md](AISDLC.md) describes the same pipeline from the point of view of change control.

## Standards

**One spec, six engines.** JavaScript (`src/chess.js`, `src/ai.js`) is the reference; Python, Go, Rust, C# and
C++ implement [ports/SPEC.md](../ports/SPEC.md). Perft counts, FEN verdicts, `--about` text, the agent prompt and
argv, and every line SPEC.md pins are byte-identical across ports and operating systems, line ends included (a
line feed alone, on Windows too); a usage error gets the same exit status and streams everywhere, in each port's
own words. The perft table in SPEC.md and the FEN cases in [ports/fen-cases.txt](../ports/fen-cases.txt) are read
by every test suite, and `scripts/ci/conformance.mjs` holds the reference and every built port to those literals,
comparing raw output bytes, on each change, on Linux, macOS and Windows: one-shot
command lines, scripted games, one shared fake agent (`scripts/ci/fake-agent.mjs`), a closed stdout, and stdout and
stderr sharing one pipe. Perft is the oracle: its positions exercise castling through check, en passant, promotion
and pins, where move generators usually go wrong.

**Agent output is hostile input.** An AI coding agent CLI is an untrusted opponent. Its reply is parsed by a
strict grammar and matched against the generated legal moves; anything else is a retry and then an engine move,
never a crash. Before it is parsed or shown, every port decodes it as UTF-8, removes its escape sequences and turns
its control and space characters into U+0020, by the same explicit rules (SPEC.md), not its language's own idea of
whitespace. The CLI runs without a shell, in an empty temporary folder, with stdin closed, a wall-clock budget, a
1 MiB output cap per stream and a process-tree kill. `evals/` holds the
hostile corpus, and every suite tests one shared hostile reply.

**Warnings are errors, everywhere.**

| Language | Gate |
|---|---|
| JavaScript | `eslint . --max-warnings=0` (complexity 10, 70 lines per function, max depth 4, 120 columns, exempting only a line that holds nothing but a regular expression); `tsc` with `checkJs`, `strict`, `exactOptionalPropertyTypes`, `noUnused*` over the rules, engine, coach and its panel, bridge, worker, the Node tests, evals and CI scripts. The three.js files (`main.js`, `scene.js`, `fx.js`, `kills.js`, `pieces.js`, `props.js`, `audio.js`) and the browser tests that drive them (`test/browser/`) are outside it: three ships no types, and `@types/three` would be a dependency the game does not otherwise need |
| Python | `ruff check` with `select = ["ALL"]` and a short ignore list, each entry with its reason; `ruff format --check`; `mypy --strict` |
| Go | `gofmt -l` empty, `go vet` for this OS and Windows, `staticcheck`; lines of at most 120 columns |
| Rust | `cargo fmt --check`; `clippy -D warnings` with pedantic, `unwrap_used`, `expect_used`, `panic` and `missing_docs`; `unsafe_code = "forbid"`; rustdoc `-D warnings`; `cargo deny`; lines of at most 120 columns |
| C# | `TreatWarningsAsErrors`, `Nullable`, `AnalysisLevel latest-all`, `EnforceCodeStyleInBuild`; `dotnet format --verify-no-changes`; lines of at most 120 columns |
| C++ | `-Wall -Wextra -Wpedantic -Wconversion -Wsign-conversion -Wshadow -Werror` with g++ and clang++; MSVC `/W4 /WX /permissive-`; clang-tidy with `WarningsAsErrors: '*'`; lines of at most 120 columns |
| Swift | `swiftc -typecheck` of the app and the coach bridge on macOS; lines of at most 120 columns |

The 120-column limit for C#, Go, C++, Rust and Swift is `scripts/ci/check-line-length.mjs`: their formatters do not
wrap, or leave comments and strings alone. It counts code points, a tab as one.

A warning is fixed at its cause. The few suppressions each state their reason next to them.

**Coverage floors are hard gates.** A run below its floor fails CI.

| Code | Floor | Tool |
|---|---|---|
| JavaScript rules, engine, coach, bridge (`src/chess.js`, `ai.js`, `coach.js`, `agentClient.js`, `platform.js`, `openings.js`, `server/`) | 100% lines, branches, functions | `node --test --experimental-test-coverage` |
| JavaScript game, scene and effects (`src/main.js`, `coachPanel.js`, `html.js`, `scene.js`, `fx.js`, `kills.js`, `pieces.js`, `props.js`, `audio.js`, `themes.js`, `aiWorker.js`) | 100% lines, branches, functions | same, in happy-dom with injected WebGL, audio and worker fakes |
| Python | 100% lines and branches | coverage.py with covdefaults |
| Go | 100% statements (Go has no branch metric) | `go test -coverprofile` |
| Rust | 100% lines and functions, 99% regions; 100% branches on a pinned nightly | cargo-llvm-cov |
| C# | 100% lines, branches, methods | coverlet.msbuild |
| C++ | 100% lines, on Linux | gcc + gcovr |
| Swift (coach server request rules and load protection) | tests only, no floor | XCTest (`swift test --package-path native`) |

Each OS compiles its own platform branches, so the floors are checked on Linux, macOS and Windows, except C++,
whose coverage is measured on Linux only: the Win32 half of `ports/cpp/process.hpp` runs in the Windows tests
but is not measured.
Code that cannot run in a given test environment is excluded, each exclusion with its reason. These are all of
them, the ones a tool applies by rule as well as the ones marked on the line:

| Where | Pragma | Reason |
|---|---|---|
| `src/scene.js` `createWebGLRenderer` | `node:coverage ignore next 3` | needs a real WebGL context, which Node does not have |
| `ports/python/gnomuschess.py` `_kill_tree` | `pragma: win32 cover` / `pragma: win32 no cover` | `taskkill` exists only on Windows; `os.killpg` only on POSIX |
| `ports/csharp/AgentHost.cs` `CanExecute` | `[ExcludeFromCodeCoverage]` | each OS can run only one of its two arms |
| `ports/csharp/StandardStreams.cs` `StandardHandle` | `[ExcludeFromCodeCoverage]` | the same: a file descriptor on POSIX, `GetStdHandle` on Windows |
| `ports/csharp/AgentHost.cs` `HasExecuteBit`, on Windows only | `[UnsupportedOSPlatform("windows")]`, filtered by `ExcludeByAttribute` in `GnomusChess.Tests.csproj` | Windows files have no execute bit; the Linux and macOS legs measure it |
| `ports/python/gnomuschess.py` `if __name__ == "__main__":` | none: covdefaults excludes the guard by rule | the tests call `main()` in process; only a real launch runs the guard |
| `ports/cpp/process.hpp` `execChild`, the `_exit` after `execv` | `GCOVR_EXCL_LINE` | runs only when exec fails, after `writeCoverageBeforeExec` (a coverage build's `__gcov_dump`) has written the forked child's counters; without that dump exec would discard them |
| `ports/cpp/agents.hpp` `agentTable`, the first row | `GCOVR_EXCL_START`/`STOP` | GCC 15 gives that line only the unwind cleanup for a later row that throws while the table is built (no block of the row itself) |
| C++ lines that hold no code (`}` and the like) | `--exclude-noncode-lines` (gcovr) | GCC 13 and later put a function's unwind cleanup on its closing brace, which no test can run |
| C++ branches on `throw` paths and unreachable branches | `--exclude-throw-branches --exclude-unreachable-branches` (gcovr) | branches the compiler adds for exception unwinding have no source to test; they change only the printed branch figure, since the C++ gate is on lines |
| Rust: up to 1% of regions (the total differs by OS: each compiles its own `cfg` items) | `--fail-under-regions 99` (cargo-llvm-cov) | the error exits of `?` operators no test can provoke in `ports/rust/src/agents.rs` and `game.rs`: a child spawned with piped stdio that has no pipe, a failing `try_wait`, an unusable temp folder, a stdin read error; every line and function is still covered |

Go and Rust need no pragmas: their platform code lives in files or `cfg` items that are compiled only on their OS.

**Tests are specifications.** A test name states one behaviour. Arrange, act, assert. Tables where the behaviour
is a table. No sleeps for ordering, no dependence on test order, fixed seeds for every random source. Property
tests (fast-check, Hypothesis, proptest, FsCheck) check FEN round trips, make/unmake symmetry, legal moves never
leaving the mover in check, SAN and UCI round trips, and mirrored positions keeping their move count; each prints
or fixes its seed so a failure replays exactly.

**A test must be able to fail.** A new test is seen failing first, against missing behaviour or a deliberately
broken implementation. Mutation testing checks the same thing at scale.

**Code reads as if one careful person wrote it.** Names say what a thing is, consistently across ports. Functions
do one job. Comments explain why, an invariant or a non-obvious decision, never what the next line does. No dead
code, no speculative abstraction. Errors are handled where they cross a boundary and never swallowed; a magic
number gets a named constant.

## Workflow: red, green, refactor

1. **Red.** Write the test that states the behaviour, or that reproduces the bug. Run it and read the failure: it
   must fail for the reason you expect.
2. **Green.** Make the smallest change that passes it. Run the whole suite for that language.
3. **Refactor.** Improve names and structure with every test green. A refactor changes no observable behaviour:
   perft, CLI output, `--about`, the agent prompt and argv stay byte-identical.
4. **Prove the test.** Break the code you just wrote (flip a comparison, drop a branch) and watch the test fail,
   or run the mutation tool for that language.

Every bug fix lands with the regression test that reproduced it. A Go fuzz crasher lands with its fix: the fuzzer
writes it under `ports/go/testdata/fuzz/`, and once committed every `go test` replays it.

## Commands

From the repository root, POSIX shell. CI runs the same commands (`.github/workflows/ci.yml`).

| Language | Tests and coverage floor | Lint and types | Mutation |
|---|---|---|---|
| JavaScript | `npm run test:coverage`; `npm run test:browser` | `npm run lint`; `npm run typecheck` | `npm run mutate` (StrykerJS, breaks below 85%) |
| Python | `cd ports/python && python -W error -m coverage run -m unittest discover && coverage report` | `ruff check . && ruff format --check . && mypy` | none wired in |
| Go | `cd ports/go && go test -race -covermode=atomic -coverprofile=cover.out ./... && go tool cover -func=cover.out` | `gofmt -l . && go vet ./... && staticcheck ./...` | none wired in |
| Rust | `cd ports/rust && cargo llvm-cov --release --locked --fail-under-lines 100 --fail-under-functions 100 --fail-under-regions 99` | `cargo fmt --check && cargo clippy --all-targets --all-features --locked -- -D warnings && cargo deny check` | `PROPTEST_DISABLE_FAILURE_PERSISTENCE=1 cargo mutants --in-place --profile release`, then `node ../../scripts/ci/mutation-score.mjs --break 85 mutants.out/outcomes.json` |
| C# | `dotnet test ports/csharp.Tests` (coverlet fails the run below 100%) | `dotnet format ports/csharp.Tests/GnomusChess.Tests.csproj --verify-no-changes` | none yet: Stryker.NET kills no mutant in this suite (see Gaps) |
| C++ | `make -C ports/cpp test`; `make -C ports/cpp coverage` (gcc + gcovr) | `make -C ports/cpp tidy` | none wired in |
| Swift | `swift test --package-path native` | `swiftc -typecheck` (see `native/AGENTS.md`) | none wired in |

Python dev tools install with `python -m pip install --require-hashes -r ports/python/requirements-dev.txt`.
Other tiers:

- Fuzzing (Go): `cd ports/go && go test -run='^$' -fuzz='^FuzzFEN$' -fuzztime=30s .`, likewise `FuzzParseAgentMove` and `FuzzSAN`.
- Sanitizers (C++): `make -C ports/cpp sanitize CXX=clang++` (AddressSanitizer and UndefinedBehaviorSanitizer, no recovery).
- Deep perft (Rust): `cargo test --release --locked -- --ignored` (start position depth 5 = 4,865,609).
- Python's slow perft tier: `GNOMUS_PERFT_MAX_NODES=10000000 python -m unittest test_rules.Perft`.
- Cross-port conformance: `bash scripts/build-ports.sh`, then `node scripts/ci/conformance.mjs`.

## Gates

`aisdlc.yml` runs on every pull request and every push to `main`. Its last job, **6 release gate**, fails unless
every stage passed, so it is the one check to require on `main`.

| Stage | Job | What fails it |
|---|---|---|
| 1 intake | `1 intake / change record` | PR description without Intent, AI assistance, Risk or Test evidence |
| 2 policy | `2 policy (agent content + hidden text)`, `2 policy (secret scan)` | instructions aimed at AI readers; hidden or bidi characters; a secret anywhere in history (gitleaks) |
| 3 evals | `3 evals (hostile agent output)` | a hostile reply that yields anything but a legal move or an engine move |
| 4 conformance | `4 conformance (six engines, one answer, <os>)` | on Linux, macOS or Windows, the reference or a port disagreeing with the SPEC perft table, a case in `ports/fen-cases.txt`, a pinned command line, the `--about` text, a scripted game, a game against the shared fake agent, or what a closed stdout prints |
| 5 build, test and quality | `5 build, test and quality / …` (all of `ci.yml`) | a failed build or test on Linux, macOS or Windows; a coverage floor missed; a lint, format, type or static-analysis finding; a Go fuzz crasher in 30 s per target; a sanitizer report; an Android, macOS or iOS build failure |
| 5 supply chain | `5 supply chain` | a high or critical advisory in shipped npm dependencies; an npm package without a valid registry signature; a lockfile entry not from registry.npmjs.org; a high-severity dependency added in a PR |
| 5 supply chain | `5 supply chain (web build)`, `5 supply chain (web build provenance)` | on `main`: the web build cannot be built, uploaded or attested |
| 6 release gate | `6 release gate` | any stage above that did not pass |

Outside the release gate:

| Workflow | When | What it checks |
|---|---|---|
| `codeql.yml` | PRs, `main`, weekly | CodeQL security-and-quality queries on JavaScript, Python, Go, C#, C++ and the workflows |
| `mutation.yml` | weekly, and on demand | StrykerJS and cargo-mutants; each breaks below a mutation score of 85% (C# has no job yet: see Gaps) |

Every checkout uses `persist-credentials: false`, and every job's token is read-only except two. CodeQL's analyze
job has `security-events: write`, which uploading its results requires. The provenance job has `id-token: write`
and `attestations: write`, and it checks out no code and runs no npm: an unprivileged job builds the archive with
`npm ci --ignore-scripts` and hands it over as an artifact. Every action is pinned to a full commit SHA with its
tag in a comment, and the gitleaks image is pinned by digest. A downloaded web build verifies with
`gh attestation verify gnomuschess-web.tar.gz --repo agentic-work/gnomuschess`.

## Repo-specific additions

These files differ from the shared template on purpose:

- **`.gitignore`** is the template's, then a block for output the template has no pattern for: the Go port's
  binary, the macOS app's `native/.build/`, the Go and Rust coverage files, cargo-mutants' `mutants.out*/` and
  Stryker.NET's `StrykerOutput/`. `ports/python/.gitignore` and `ports/csharp.Tests/.gitignore` cover those
  ports' tool caches.
- **`.github/pull_request_template.md`** names this project's risks (the rules engine, a port, the agent bridge,
  mobile builds) and its evidence (perft numbers) in two of its comments; the sections are the template's.
- **`aisdlc.yml`**, **`SECURITY.md`** and the gate scripts beyond the template's seven are this repository's own,
  as the template notes: six engines, an agent bridge and mobile builds need more gates than the template has.

## Gaps

What this repository does not do yet, stated so nobody has to discover it:

- **Mutation testing** covers JavaScript (`src/chess.js`, `src/ai.js`, `server/agents.js`, `src/agentClient.js`),
  and Rust. `server/bridge.js` and `src/coach.js` scored 79.5% and 82.9% in a one-off StrykerJS run, under the
  85% floor, so they are not in the weekly run yet. Python, Go and C++ are checked with hand-written mutants
  (57 of 60, 41 of 41 and 30 of 30 killed; the Python survivors are equivalent alpha-beta boundary mutants), not
  with a tool in CI.
- **Stryker.NET kills no C# mutant yet.** On Windows it killed 0 of 11 mutants around `Chess.InCheck`, among them
  one that `dotnet test` fails in 4 seconds; each run waited out the timeout. The likely cause: its VSTest runner
  switches mutants on in the test host, and xUnit v3 runs the tests in a separate process. A full run in a Linux
  container went past the job's 180-minute limit. So C# has no mutation job until it does; its tests are held to 100% line, branch and method coverage.
  Stryker.NET's Microsoft Testing Platform runner is a preview and fails this suite's first run.
- **C# process groups on POSIX.** .NET starts a process in a new process group only on Windows
  (`ProcessStartInfo.CreateNewProcessGroup` is Windows-only), so on Linux and macOS the C# port kills the agent and
  the descendants it can reach through parent links. A child the agent leaves behind after exiting survives the
  run; the other four ports kill it with the agent's process group. The conformance gate holds the other ports to
  that on POSIX and names C# as the known exception.
- **Windows handles.** On Windows the Rust and C# standard libraries start the agent with every inheritable handle,
  the port's own stdout among them, so a child the agent leaves behind keeps that pipe open after the port exits.
  Rust would need unsafe code for a handle list (the crate forbids it) and .NET has no API for one. The conformance
  gate times each port's own exit.
- **The coach server's AppKit, Network and FoundationModels code** (`native/CoachServer.swift`) is typechecked on
  macOS only; its request rules and load protection run their tests on any OS.
- **Fuzzing** runs only for Go. The other ports use property tests over arbitrary and corrupted input instead.
- **C++ coverage** is gated at 100% of lines on Linux only (gcc and gcovr). gcovr prints a branch figure but does
  not gate it.
- **Type checking** leaves out the three.js files of the web game and their browser tests (see Standards).
- **The web game's `App`** (`src/main.js`) still holds board input, animation, the opponents and the menus; only
  the coach panel (`src/coachPanel.js`) has its own class so far.
- **Differential testing** is the conformance gate's fixed checks: command lines, scripted games and fake-agent
  behaviours. There is no `divide` mode and no stdio JSON protocol for comparing ports on generated positions yet.

## Owner steps

These need repository settings or actions outside the allowlist, so they are not in the workflows:

- **Require `6 release gate`** on `main` in a ruleset, and block force pushes.
- **OpenSSF Scorecard.** `ossf/scorecard-action` is not on this repository's action allowlist. Allowing it at a
  pinned SHA and running it weekly with `publish_results: true` and `security-events: write` would publish the
  score and upload its SARIF to code scanning.
- **Dependabot version updates** need a `.github/dependabot.yml` for npm, pip, gomod, cargo, nuget and
  github-actions.
- **OpenSSF Best Practices badge**: apply at bestpractices.dev.
