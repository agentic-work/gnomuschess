# Go port of Gnomus Chess

Terminal chess game, standard library only (go 1.22+). The contract is `../SPEC.md`; the JavaScript engine
(`src/chess.js`, `src/ai.js`) is the reference. `scripts/ci/conformance.mjs` checks this port against both.

## Layout
- `chess.go` rules: strict FEN load, move generation, make/unmake, SAN, status, perft.
- `engine.go` negamax + quiescence, evaluation tables (copied from `src/ai.js`), `BestMove`.
- `agents.go` AI coding agent detection, prompt, reply parsing, headless call, fallback note.
- `process_unix.go`, `process_windows.go` binary names, executable check and process-tree kill per platform.
- `main.go` the command line (`parseArgs`: left to right, values checked as read, stops at the first command),
  `execute`, exit statuses, and the game loop (`play`, which takes an io.Reader and a printer so tests drive it).
- `*_test.go` one test file per source file; `helpers_test.go` holds the fixtures, `fuzz_test.go` the
  fuzz targets (FuzzFEN, FuzzParseAgentMove, FuzzSAN). `chess_test.go` reads the perft table from
  `../SPEC.md` and the FEN cases from `../fen-cases.txt`.

## Commands
```
cd ports/go
gofmt -l . && go vet ./... && staticcheck ./...
go test -covermode=atomic -coverprofile=cover.out ./... && go tool cover -func=cover.out   # total 100.0%
go test -run='^$' -fuzz='^FuzzSAN$' -fuzztime=30s .                                           # same for FuzzFEN, FuzzParseAgentMove
go run . --perft 4            # 197281
go run . --bestmove 3 "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1"   # a1a8
```

## Invariants
- Every FEN goes through the strict check in `ports/SPEC.md`, including its two board rules: the side not to
  move is not in check, and an en-passant square is empty, on rank 6 (White to move) or 3 (Black to move),
  with the enemy pawn that just skipped it in front and its start square empty. Bad FEN: stderr, exit 2.
- Exit statuses: 0 success (also `-h`, whose usage goes to stdout), 2 usage (flags, DEPTH 1-99, FEN,
  opponent), 1 anything else (write or read failure).
- Agents run in a fresh empty temp folder without `CLAUDECODE`, looked up only in absolute PATH entries
  (`node` for npm shims too), stdout before stderr, at most 1 MiB per stream, 120 s per attempt, and on
  timeout or overflow the whole process tree is killed. Output is cleaned (`cleanOutput`) before it is parsed
  or quoted in the fallback note.
- Perft counts match SPEC.md: `TestPerftMatchesSpecAndRestoresThePosition` reads them from SPEC.md.
- `BestMove`: random only among exact ties (the caller passes `pick`); root window `(-inf, -(best-1))`.
  Scores carry no noise: a failed-low bound plus noise can beat a forced mate.
- Exact strings: `<who> plays <SAN>` (who = agent Name or `Gnomus engine`, also on fallback),
  the fallback note, the About text, the no-agent line, the banner ending `Type 'about' for more.`, the help
  line, the not-a-legal-move reply and the game-over line.
- The prompt text and legal-move order (generation order, a1 upward) are part of the contract.
- `MOVE:` is matched case-insensitively. Moves may carry `*` `` ` `` `"` `'` `.` anywhere and `+`/`#` at
  the end; `0-0` and `0-0-0` mean castling.

## Landmines
- Tests never run a real agent CLI. The test binary is its own fake agent (`fakeAgent`,
  `installAgent`: `GNOMUS_FAKE_*` variables, see `helpers_test.go`) and runs `main` itself under
  `GNOMUS_RUN_MAIN=1`, so process tests behave the same on Windows and Unix and count towards coverage.
- Tests that depend on detection call `noAgents(t)` or `installAgent`: the suite may run inside an agent,
  which sets `CLAUDECODE` and changes the `--agents` output.
- The prompt is passed as one argv element and never goes through a shell.
- Windows: `lookBin` tries `.exe`/`.cmd`/`.bat`; `commandFor` runs npm `.cmd` shims as `node <target>`
  (never cmd.exe) and refuses other batch files. The tree kill uses `%SystemRoot%\System32\taskkill.exe`
  (`C:\Windows` when SystemRoot is not absolute) and kills the agent itself when taskkill fails.
