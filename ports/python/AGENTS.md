# Python port

Terminal Gnomus Chess: play the built-in engine or a locally signed-in AI coding agent CLI.
The contract is `../SPEC.md`, which all ports share. The JS engine (`src/chess.js`, `src/ai.js`) is the reference.

## Layout
- `gnomuschess.py`: the whole program, standard library only, Python 3.10+. Sections: rules (`Chess`, `perft`),
  engine (`evaluate`, `quiesce`, `search`, `best_moves`, `best_move`), agents (`AGENTS`, `detect_agents`,
  `build_prompt`, `parse_agent_move`, `run_agent`, `agent_move`), terminal game (`Session`, `play`), command line (`main`).
- Tests (unittest, one behaviour each): `test_rules.py` (strict FEN, move generation, SAN, status, perft),
  `test_engine.py`, `test_agents.py` (detection, prompt, parsing, shims, the sandboxed process), `test_game.py`,
  `test_cli.py`, and `test_properties.py` (Hypothesis: FEN round trip, make/unmake, mirroring, SAN round trip,
  untrusted text, a move/undo state machine).
- `spec_fixtures.py`: reads the perft table from `../SPEC.md` and the FEN cases from `../fen-cases.txt`, so
  every port tests against the same numbers and verdicts.
- `pyproject.toml`: ruff, mypy and coverage settings. `requirements-dev.txt`: pinned, hashed dev tools
  (compiled from `requirements-dev.in`).

## Commands (run in this folder)
- Tests, standard library only: `python -m unittest` (the property tests skip without Hypothesis)
- Dev tools (Python 3.11+, the oldest coverage supports; they still check the port against 3.10):
  `python -m venv .venv`, then `.venv/bin/python -m pip install --require-hashes -r requirements-dev.txt`
  (`.venv\Scripts\python` on Windows). pyright, as configured in `pyproject.toml`, reads `.venv`.
- Gate: `ruff check . && ruff format --check . && mypy && GNOMUS_REQUIRE_HYPOTHESIS=1 coverage run -m unittest &&
  coverage report` (the variable makes a failed Hypothesis import an error instead of a skip)
  (100% line and branch coverage; `fail_under = 100`)
- Slow perft rows: `GNOMUS_PERFT_MAX_NODES=10000000 python -m unittest test_rules`
- Run: `python gnomuschess.py [--opponent engine] [--color b] [--depth 3]`
- Spec checks: `python gnomuschess.py --perft 4` prints `197281`;
  `python gnomuschess.py --bestmove 3 "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1"` prints `a1a8`.

## Invariants
- Every FEN goes through the strict check in `ports/SPEC.md`, its two board rules included (bad FEN: stderr,
  exit 2). The command line never shows a traceback: usage errors and bad FENs exit 2, Ctrl-C exits 130 after
  killing a running agent's process tree.
- Agents run in a fresh empty temp folder without `CLAUDECODE`, found only in absolute PATH entries, stdin closed,
  output stdout before stderr. A timeout, or a stream past 1 MiB, fails the attempt (`AgentRunError`, no output
  kept) and kills the whole process tree (`taskkill /T` on Windows, the session's process group on POSIX);
  leftover children may hold the pipes for 2 s at most, one grace for both pipes together.
- stdout and stderr are written as UTF-8 whatever the locale, with unencodable text escaped
  (`backslashreplace`); a failed write to stdout is one `gnomuschess:` line on stderr and exit 1.
- Each of the two attempts per move has its own 120 s timeout. Output is cleaned (`clean_output`) before it is
  parsed or quoted (`snippet`).
- Output strings (about, no-agent line, prompt, `--agents` lines, `<who> plays <SAN>`, fallback
  message, help line, not-a-legal-move reply, game-over line) are byte-for-byte spec text. Change them only together with SPEC.md and every other port.
- Engine: no random noise on scores. Ties at the root are kept with the window `(-inf, -(best - 1))` and one is
  picked by the injected `pick` (default `random.choice`). Move ordering is a stable sort, so ties keep
  generation order like `src/ai.js`.
- `make`/`unmake` are the fast internal pair. `move`/`undo` also maintain `keys` for threefold repetition.

## Landmines
- No test runs a real agent CLI (claude, codex, gemini): they inject `which`/`exists`/`run`/`ask_agent`, or run
  this Python as a fake agent through `run_agent`.
- Default arguments bind at definition time: patching `gnomuschess.run_agent` or `builtins.input` does not reach
  `agent_move` or `play`. Pass the fake in, or patch `sys.stdin`.
- Agent argv goes to `subprocess.Popen` as a list (the prompt is one element, no shell). Keep it that way.
- `Moves so far:` joins with spaces and `Legal moves:` with `, `. This matches `server/agents.js` and the other ports.
- Perft past depth 3 is slow in CPython; the default test tier skips rows above 10,000 nodes.
