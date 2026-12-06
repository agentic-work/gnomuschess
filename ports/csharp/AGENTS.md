# ports/csharp - Gnomus Chess terminal port (C#)

Single-binary terminal chess, no NuGet dependencies in the shipped program. Behaviour is fixed by
`ports/SPEC.md`; the JavaScript engine (`src/chess.js`, `src/ai.js`) is the reference when the spec is unclear.

## Layout
- `Chess.cs` - rules: move generation, FEN (strict check, reachability), SAN, `FindMove`, status, perft.
- `Engine.cs` - negamax alpha-beta + quiescence, `BestMove` (randomness injected).
- `Agents.cs` - agent table, detection, prompt, `MOVE:` parsing, npm shim handling, `AskMove`.
- `AgentHost.cs` - environment, home folder and PATH lookup, injectable for tests.
- `AgentProcess.cs` - runs one agent CLI: timeout, pipe grace, output cap, fresh folder.
- `Cli.cs` - argument parsing (`Cli.Parse` returns a `Command`) and the one-shot commands.
- `Game.cs` - the interactive loop and every in-game string.
- `StandardStreams.cs` - stdout and stderr: a redirected stream is written as UTF-8 through its own handle,
  since .NET's console streams use the console code page and drop writes to a closed pipe silently.
- `Program.cs` - the entry point; the only code that touches the real console and environment.
- `GnomusChess.Build.props`, `analyzers.globalconfig` - shared with `ports/csharp.Tests`: nullable, warnings
  as errors, `AnalysisLevel` latest-all, code style enforced in the build, deterministic builds.

## Build and test
```
cd <repo root>
bash scripts/build-ports.sh csharp                           # locked restore, warnings are errors
dotnet test ports/csharp.Tests                               # xUnit + FsCheck; fails under 100% line/branch/method coverage
dotnet format ports/csharp.Tests/GnomusChess.Tests.csproj --verify-no-changes
```
The test suite starts real processes for the agent-runner tests, with a Node.js script standing in for the
agent CLI, so Node.js must be on PATH. Targets net10.0 (LTS) with RollForward=Major.

## Invariants
- Every FEN goes through the strict check in `ports/SPEC.md` with its two board rules (side not to move not in
  check; an en passant square that the enemy pawn has just skipped). Bad FEN: stderr, exit 2. The xUnit suite
  reads the perft table and the FEN cases from `../SPEC.md` and `../fen-cases.txt` (copied next to the tests).
- Usage errors (DEPTH outside 1-99, `--depth` outside 1-5, `--color` other than w/b, unknown option) exit 2.
  An unquoted FEN after `--perft DEPTH` / `--bestmove DEPTH` is the rest of the command line.
- Agents run in a fresh empty temp folder without `CLAUDECODE`, looked up only in absolute PATH entries,
  stdout before stderr. The `node` for an npm shim is `node.exe` (Windows) or `node`, never a `.cmd`.
- An agent run is bounded: 120 s timeout (tree killed), 2 s for the pipes after exit (a grandchild may hold
  them), 1 MiB per stream (one byte more fails the run and kills the CLI). Failures are `AgentReply.Failure`,
  shown but never parsed.
  Output is cleaned (`Agents.CleanOutput`) before it is parsed or quoted (`Agents.Snippet`).
- Output strings (About, no-agent hint, banner ending, help line, not-a-legal-move reply, game-over line,
  `<who> plays <SAN>`, fallback line) are
  byte-identical to SPEC.md and pinned in the xUnit suite. `<who>` is `AgentSpec.Name` or
  `Gnomus engine`, including when the engine plays after an agent fallback; the fallback line uses the agent id.
- `BestMove` is random only among exact ties via the root window `(-Inf, -(best - 1))`; scores carry
  no noise, since noise on a fail-low bound could lift a worse move above a forced mate. The back-rank mate
  FEN gives `a1a8` at depths 1-3 every time.
- `Inf` is 1,000,000, not `int.MaxValue`: the root window negates and offsets it.
- Detection never runs a model. The prompt is one argv element; no shell. stdin closed.
- Windows `.cmd`/`.bat` agents never run through cmd.exe: `Agents.CommandFor` (pure, injected reader) turns npm
  shims into `node <target>` and refuses other batch files ("batch file"); the engine then plays.

## Landmines
- Tests never run a real agent CLI: `Game` and `Cli` take an `AgentRunner`, and the tests pass a scripted
  one. Only `AgentProcessTests` start processes, and only Node.js scripts.
- `Pseudo` generation order is part of the contract (engine tie order, prompt move order).
- SAN calls `Moves()` and Make/Unmake, so it is not safe to call mid-search.
- `AgentHost.CanExecute` and `StandardStreams.OpenHandle` are the coverage exclusions: each OS can only run one
  of their arms.
- On Linux and macOS the agent shares the port's process group: .NET can start a new group only on Windows. The
  tree kill follows parent links, so a child the agent leaves behind after exiting survives (SPEC.md, the C#
  exception).
- On Windows `Process.Start` passes the agent every inheritable handle, the port's own stdout among them, so a
  child the agent leaves behind keeps that pipe open after the port has exited; .NET has no API for a handle list.
