# ports/cpp - Gnomus Chess C++ terminal port

Purpose: a dependency-free C++17 terminal chess game that behaves exactly like the other ports. The
contract is `ports/SPEC.md`; the JavaScript engine (`src/chess.js`, `src/ai.js`) is the reference.

## Layout
- `chess.hpp` - rules: `Board`, `Position`, `parseFen` / `validFen`, `Chess` (moves, make/unmake, SAN,
  status), `perft`. No I/O, no clock, no randomness.
- `engine.hpp` - evaluation, quiescence, alpha-beta `search`, `bestMove` with an injected `TiePicker`.
- `process.hpp` - `runCommand`: one child process with bounded time and output, in a fresh temp folder,
  whole tree killed afterwards (Win32 job object or POSIX process group).
- `agents.hpp` - the agent table, detection from an injected environment, `commandFor` (npm shims),
  `runAgent`, the prompt, and the strict reply parser.
- `game.hpp` - the terminal game over a `Console` (in, out, err), with agents, agent runs and tie-breaks
  injected. `cli.hpp` - argument handling, and `runProgram`, the boundary
  that turns any escaping exception into one stderr line and exit 1.
- `gnomuschess.cpp` - `main`. CI also compiles this file on its own; the headers sit next to it.
- `tests/` - the unit tests: `check.hpp` (a tiny harness), `support.hpp` (temp folders, scoped environment,
  fake environment), `spec_fixtures.hpp` (the perft table and FEN cases from `ports/`, found through
  `GNOMUS_PORTS_DIR`, which the Makefile and CMakeLists.txt define), one `test_*.cpp` per header. `tests/main.cpp` doubles as the child process of the
  process tests (`--child MODE`) and, copied as `claude`, as a fake agent CLI.

## Build and test (from ports/cpp)
    make test                          # unit tests
    make sanitize                      # ASan + UBSan
    make coverage                      # gcc --coverage + gcovr, fails below 100% of lines
    make tidy                          # clang-tidy with .clang-tidy (bugprone, cert, modernize, performance)
    cmake -S . -B ../../build/cpp && cmake --build ../../build/cpp && ctest --test-dir ../../build/cpp
`unit_tests FILTER` runs the tests whose name contains FILTER (`ctest -R perft` runs `unit_tests perft`).

## Invariants
- Perft numbers and FEN verdicts come from `ports/SPEC.md` and `ports/fen-cases.txt`, read by the unit tests.
- `--perft`, `--bestmove`, `--about`, `--agents` and the game texts are byte-identical to SPEC.md.
- `bestMove`: root window `(-inf, -(best - 1))`, random only among exact ties. A random offset on a score
  would turn a failed-low bound into a false best move, possibly above a forced mate.
- A FEN is accepted only when the side that just moved is not in check and the en passant square is one the
  enemy pawn has just skipped (rank 6 with White to move, rank 3 with Black; empty; the pawn in front of it).
- Agent processes: argv only, `execv` / `CreateProcessW` with a resolved absolute path, stdin from the null
  device, `CLAUDECODE` removed, 120 s timeout, 1 MiB output cap per stream, a 2 s grace
  for grandchildren that keep the pipes open after the agent exits. Output is stdout, then stderr.
- npm `.cmd`/`.bat` shims run their JS target with a `node` found on absolute PATH entries; on Windows only
  `node.exe` qualifies. Other batch files are refused with an error containing `batch file`.
- The tests never run a real agent CLI: game tests inject an `AgentRunner`, and process tests run the test
  binary itself.

## Coverage notes
- Line coverage is measured on Linux (gcc + gcovr) and must be 100%. The Win32 half of `process.hpp` is
  tested on Windows (CMake + MSVC) but not measured.
- `GCOVR_EXCL_LINE` marks one line: the `_exit` after a failed `execv` in the forked child, which runs after
  gcov has already written that process's counters.
