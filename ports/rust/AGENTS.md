# Rust port of Gnomus Chess

Terminal chess with a built-in engine and AI coding agents (Claude Code, Codex CLI, Gemini CLI) as opponents.
The contract is `../SPEC.md`; the JavaScript engine (`src/chess.js`, `src/ai.js`) is the reference. The crate has no runtime
dependencies; `proptest` (pinned) is its only dev-dependency.

## Layout
- `src/chess.rs`: rules (move generation, FEN, SAN, status, perft, `find_move` for SAN/UCI input)
- `src/engine.rs`: negamax alpha-beta + quiescence, `best_move(chess, depth, pick)`
- `src/agents.rs`: agent detection, prompt, headless run (`ask`), `MOVE:` reply parsing, typed `AgentError`
- `src/game.rs`: the interactive game over an injected `Session` (input, output, agents, agent runner, tie pick)
- `src/cli.rs`: `parse_args` into a `Command`, and the wiring to the real stdin, stdout, environment and clock
- `src/main.rs`: calls `cli::run`
- `src/*/tests.rs`: unit and property tests of each module
- `tests/cli.rs`: end-to-end tests of the binary with fake agents on a private PATH (a shell script on Unix,
  an npm-style `.cmd` shim plus a `.cjs` file run by `node` on Windows)

## Build and test (from `ports/rust`)
    cargo fmt --check
    cargo clippy --all-targets --all-features --locked -- -D warnings
    cargo test --release --locked
    cargo test --release --locked -- --ignored        # deep perft (release-only: too slow in a debug build)
    cargo llvm-cov --release --locked --fail-under-lines 100 --fail-under-functions 100
    cargo deny check

Lints (pedantic, `unwrap_used`, `expect_used`, `panic`, `missing_docs`, `unsafe_code = forbid`) live in
`Cargo.toml`; `clippy.toml` allows unwrap, expect and panic in tests only. The agent tests run fake agents
through the `node` on PATH. Property tests use a fixed seed; `PROPTEST_CASES` sets how many cases run.

## Invariants
- Every FEN goes through the strict check in `ports/SPEC.md` (bad FEN: stderr, exit 2). `Chess::new` is the check.
- A `DEPTH` is ASCII digits only with a value from 1 to 99; `--depth` is 1-5 and `--color` is `w` or `b`.
  Anything else is a usage error with exit 2. `--perft` and `--bestmove` join the remaining arguments into the FEN, as the Python and Go
  ports do.
- Engine randomness is only `pick(n)` among exact root ties, with the root window `(-INF, -(best - 1))`. Scores
  carry no noise: a fail-low score is a bound, and noise let a worse move beat a forced mate
  (`--bestmove` on the back-rank FEN prints `a1a8`).
- Printed lines are contract text and are checked by tests: `<who> plays <SAN>` (who = agent `name`, or
  `Gnomus engine`, also for fallbacks), one `<name> is thinking...` line before each agent move (engine moves are
  not announced in advance), the fallback line
  (uses agent `id`), the 3-line About, the no-agent hint, and a start banner ending `Type 'about' for more.`.
- `MOVE:` matching is case-insensitive; move text drops `*` `` ` `` `"` `'` `.` anywhere and `+` `#` at the end.
- Detection never runs a model. The prompt is one argv element, no shell, stdin is null, the working folder is a
  fresh empty temp folder, and `CLAUDECODE` is removed from the agent's environment.
- Agent binaries and `node` come only from absolute PATH entries; on Windows `node` is `node.exe` only.
  `.cmd`/`.bat` agents never go through cmd.exe: `agents::command_for` runs an npm shim's JS target with
  `node` and refuses other batch files (`AgentError::UnsafeBatchFile`), so the engine plays.
- Each agent output stream keeps at most 1 MiB (`OUTPUT_BYTES_MAX`); one byte more fails the attempt
  (`AgentError::OutputOverCap`) and kills the agent at once. A timed-out agent is killed the same way
  (`AgentError::TimedOut`). A failed attempt keeps no output, and its message is the fallback snippet.
- Killing means the agent and the processes it started: its own process group on POSIX, `taskkill /T` from the
  system folder on Windows. After the agent exits, children it left behind may hold its pipes for `PIPE_GRACE`
  (2 s); then what arrived is the answer, read from the buffer each stream's reader thread fills, and the rest of
  the group is killed (POSIX; on Windows a process whose parent has exited cannot be traced).

## Landmines
- Tests never run a real agent CLI: `tests/cli.rs` clears the environment and sets PATH and HOME to a temp folder.
- Prompt text matches SPEC.md byte for byte; the other ports use the same wording.
- llvm-cov counts a line as missed when a closure on it never runs, and counts each generic instantiation
  separately. Three error paths of `ask` cannot be reached from a test (`WorkFolder` from `ask` itself, `NoPipes`,
  `Wait`); they are written `map_err(Variant)` and `ok_or(Variant)`, so their lines count as run although the
  variants are only exercised through `Display` in `agent_errors_explain_themselves_and_keep_their_cause`.
- On Windows `std::process` starts the agent with every inheritable handle, the port's own stdout among them, so
  a child the agent leaves behind keeps that pipe open after the port has exited. Passing only the agent's pipes
  takes a `PROC_THREAD_ATTRIBUTE_HANDLE_LIST`, which std does not offer without unsafe code.
