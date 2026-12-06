# Gnomus Chess terminal ports: shared spec

Every port (Python, Go, Rust, C#, C++) is a single-binary terminal game with no third-party
dependencies. They share the rules, the engine, the agent contract and every output string pinned
below; prompts, the banner, the board frame and any line not pinned here may differ from port to port. The
JavaScript engine in `src/chess.js` / `src/ai.js` is the reference implementation.

## Command line

```
gnomuschess                       interactive game (asks for what the options below leave out)
gnomuschess --opponent ID         engine | auto | claude | codex | gemini
            --color w|b           side the human plays (default w)
            --depth N             engine search depth, 1-5 (default 3)
gnomuschess --agents              list detected AI coding agents and exit
gnomuschess --about               print the about text and exit
gnomuschess -h | --help           print the usage and exit
gnomuschess --perft DEPTH [FEN]   print the perft node count and exit (FEN defaults to start)
gnomuschess --bestmove DEPTH FEN  print the engine's best move in UCI (e.g. e2e4) and exit
```

`auto` = first *ready* agent (the one the program is running inside first), else `engine`.

Arguments are read from left to right, and reading stops at the first command (`--agents`, `--about`, `-h` or
`--help`, `--perft`, `--bestmove`): the arguments after it are never read as options. Each option takes its value
from the next argument (`--perft=2` is an unknown option), and the value is checked as soon as it is read, so a
`--depth` outside 1-5 or a `--color` other than `w` or `b` is a usage error even when a command follows.
`-h` and `--help` print the usage to stdout and exit 0.

`DEPTH` is ASCII digits only, no sign, with a value from 1 to 99: no search that deep can finish, and the cap keeps
every port's recursion far inside its stack. The FEN is every argument after `DEPTH`, joined with single spaces:
a FEN split across arguments reads the same as a quoted one, and an extra argument, even one that looks like an
option, becomes part of the FEN. A FEN that is empty or only spaces is no FEN: `--perft` counts the start
position and `--bestmove` is a usage error. A FEN that fails the check below prints the line `gnomuschess: bad FEN`
to stderr, nothing to stdout, and exits 2; the line is all of stderr, with no usage text after it. `--bestmove` on
a position with no legal move prints `(none)` and exits 0.

A usage error (an unknown option, a missing or bad value) prints a message to stderr, nothing to stdout, and
exits 2. An `--opponent` that is empty, unknown or not installed is found when the game starts: it prints a
message to stderr and exits 2 before any move.

When stdout cannot be written (a closed pipe, a full disk), the program prints one line starting
`gnomuschess: ` to stderr and exits 1. stdout and stderr may be one and the same pipe (`2>&1`): the program runs
as it does on two.

Output is UTF-8, and every line written to a pipe or a file ends with a line feed alone, on Windows too, so the
bytes of each pinned line are the same in every port on every OS. (A terminal may get the platform's line end.)

## Rules engine

Squares 0..63, a1 = 0, h1 = 7, a8 = 56. Full legal move generation: castling (rights + not
through check), en passant, promotion to q/r/b/n, check, checkmate, stalemate, 50-move rule,
threefold repetition (key = first four FEN fields), insufficient material (bare kings, or one
minor piece). FEN load/save. SAN output with disambiguation and `+` / `#`.

Known simplifications, shared by every port: the repetition key includes the en-passant square after any
double pawn push, even when no capture is possible (FIDE counts those positions as equal, so a few
repetitions are noticed one cycle later); K+B v K+B on same-coloured squares is not called insufficient;
threefold and 50-move draws end the game at once instead of waiting for a claim.

FEN input is strict (every port, and the web bridge, refuse anything else): 4 to 6 fields separated by runs of
spaces (U+0020), with spaces before the first field and after the last ignored; no other character separates
fields, tab included;
placement of exactly 8 ranks separated by `/`, each made of `pnbrqkPNBRQK` and digits `1`-`8` covering exactly
8 squares, with exactly one `K` and one `k`; side to move `w` or `b`; castling `-` or up to four of `KQkq`;
en passant `-` or a square on rank 3 or 6; half-move and full-move counters, when present, of 1 to 6 digits. Two
rules need the board: the side not to move must not be in check (the side that just moved cannot have left its
own king attacked), and an en passant square must be one the enemy pawn has just skipped: on rank 6 with White
to move (rank 3 with Black to move), empty, with an enemy pawn on the square in front of it and that pawn's
start square behind it empty. Any other square would let the capture erase a piece or take nothing.
[`fen-cases.txt`](fen-cases.txt) holds these rules as cases that every test suite and the conformance gate read.

Perft must match (these are the CI tests):

| FEN | depth: nodes |
|---|---|
| `rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1` | 1:20 2:400 3:8902 4:197281 |
| `r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1` | 1:48 2:2039 3:97862 |
| `8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1` | 1:14 2:191 3:2812 4:43238 |
| `r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1` | 1:6 2:264 3:9467 |
| `rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8` | 1:44 2:1486 3:62379 |

`--perft` prints only the number.

## Engine

Negamax alpha-beta + quiescence (captures only, 4 plies), MVV-LVA ordering, material
(p100 n320 b330 r500 q900) plus the piece-square tables in `src/ai.js` (Tomasz Michniewski's
"Simplified Evaluation Function"). Mate score 100000 - ply.
Best move: search each root move with the window `(-inf, -(best - 1))`, keep every move whose score equals
the best, and pick one of those at random. Never add random noise to scores: a failed-low search returns a
bound, and noise on a bound can lift a worse move above a forced mate.
`--bestmove D "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1"` must print `a1a8` (back-rank mate) every time, for D = 1, 2, 3.

## Human input

SAN (`Nf3`, `exd5`, `O-O`, `e8=Q`, check marks optional) or UCI (`g1f3`, `e7e8q`).
A line of input (a move, a command, or the answer to a setup question) is the bytes up to the next line feed,
without it and without a carriage return just before it, decoded as UTF-8 with U+FFFD as agent output is, then
trimmed of spaces (U+0020) and tabs at both ends. Nothing else is trimmed, and no length ends the game.
A line that is no command is matched whole as a move, the same way as the move an agent names: `*`, `` ` ``, `"`, `'` and `.` are dropped wherever they are, then any run of `+` and `#` at the
end; `0-0` and `0-0-0` read as `O-O` and `O-O-O`; the result is matched against the SAN of a legal move without
its check mark, or against its UCI in any case. So `**e4**`, `e4#+` and `E2E4` play e4, while `+e4` and `e 4`
are no move. When the line names no legal move the game prints
`Not a legal move: <line>. Type 'moves' to list them.` and goes on.
Commands: `moves` (list legal), `undo`, `help`, `about`, and `quit` or `exit` to leave. `help` prints exactly
`Moves: SAN (e4, Nf3, O-O, e8=Q) or UCI (e2e4, e7e8q). Commands: moves, undo, about, help, quit.` An empty line does
nothing; the end of input leaves the game. `undo` takes back the last full turn: the computer's reply and the
human's move before it. When the computer opened the game and has made the only move so far, `undo` takes that
move back and the computer moves again; with no move played, it changes nothing.
The board is printed after every move, white at the bottom whichever side the human plays, ranks/files labelled,
with each rank's eight squares separated by single spaces, using letters (`PNBRQK` white, `pnbrqk` black, `.`
empty).
When the game is over, the last board is followed by one line: `Checkmate. White wins.` (or `Black wins.`),
`Stalemate. Draw.`, or `Draw.` for the 50-move rule, threefold repetition and insufficient material.

Setting up: the game asks for the colour when neither `--color` nor `--opponent` is given (otherwise the human
plays White unless `--color b`), and for the opponent when `--opponent` is not given. An answer to the colour
question that starts with `b` or `B` means Black, anything else White. The opponent question lists `engine` and the
id of every installed agent, ready or not, and the answer is one of those ids. An agent run can cost money, so it is
never the default: any other answer, a number, an empty line or the end of input, means the engine, and the game
starts. Prompts read from stdin whether or not it is a terminal.

## AI coding agent opponent

Detection never runs a model. An agent is **installed** when its binary is on `PATH`, and
**ready** when it is installed and one of its auth markers exists (env var set and non-empty,
or path under `$HOME` exists). It is **active** when its "inside" env var is set, i.e. this
program is being run from inside that agent; active agents sort first.

| id | binary | headless argv (prompt is one argv element, never through a shell) | auth markers | inside env |
|---|---|---|---|---|
| claude | `claude` | `claude -p PROMPT --output-format text` | `ANTHROPIC_API_KEY`, `~/.claude.json`, `~/.claude` | `CLAUDECODE` |
| codex | `codex` | `codex exec PROMPT` | `OPENAI_API_KEY`, `~/.codex/auth.json` | - |
| gemini | `gemini` | `gemini -p PROMPT` | `GEMINI_API_KEY`, `~/.gemini` | - |

`--agents` prints one line per known agent:
`<id> <ready|installed|missing>[ active] <path or ->`

Prompt (exact text; `{}` are substitutions, SAN; the history is space separated, the legal moves comma+space separated):

```
You are playing chess as {White|Black} in a game against a human. Do not use any tools.
Position (FEN): {fen}
Moves so far: {san history or (none)}
Legal moves: {all legal SAN moves}
Reply with exactly one line: MOVE: <one move copied from the legal moves list>
```

On Windows, detection tries `<bin>.exe`, `<bin>.cmd`, `<bin>.bat` in each PATH directory, in that order, and never
the bare `<bin>`: Windows cannot run a file without an extension, and npm puts a POSIX shell script there.
npm installs most agent CLIs as `.cmd` shims, and those must never run through `cmd.exe`: it breaks the
multi-line prompt and reads `<` `>` as redirection. For a `.cmd`/`.bat` path, read the file, find the first
`"%dp0%\<target>.js"` (also `%~dp0%`, `.cjs`, `.mjs`) and run `node <dir of the shim>\<target> <args...>`.
If the file cannot be read or has no such target, the attempt fails with
`<file name> is a batch file gnomus chess cannot run safely; install the CLI's native binary`, and with
`node is not on PATH, so the npm shim cannot run` when there is no `node`. `<file name>` is the base name, so the
reason fits in the snippet below.
Tests that fake PATH or HOME must build paths with the platform's own path join, so they pass on Windows.

The agent runs with its working directory set to a new, empty temporary directory (removed afterwards), so
it does not start in the user's project or load this repository's `CLAUDE.md` / `AGENTS.md` (it still runs
with the user's permissions), and without the "inside" env vars of the table above. Agent binaries are only
looked up in absolute `PATH` entries (never the current directory), and the `node` that runs an npm shim is
resolved the same way (only `node.exe` on Windows: a `node.cmd` would bring `cmd.exe` back). A `~/` auth marker
counts only when the home folder (`HOME`, else `USERPROFILE`) is set to an absolute path: an empty or relative
one would find a project's own `.claude/` in the working directory. Output is stdout followed by stderr (never
interleaved): a CLI that echoes the prompt on stderr must not have the prompt's own `MOVE:` line read as its
answer. Each stream is decoded on its own, so a character cannot begin on stdout and end on stderr.

stdin is closed (`/dev/null`). Each attempt has its own 120 s timeout. At most 1 MiB (1,048,576 bytes) is kept
from each of stdout and stderr. (The web bridge gives both attempts one 140 s budget, so that it answers before
the browser gives up at 150 s.) An attempt ends in one of two ways:

- **The agent exits**, whatever its exit status: its output is read for a move. Children it leaves behind may
  hold its output pipes for at most 2 s after it exits; then the output that has arrived is kept, as if they had
  closed the pipes, and the process tree is killed.
- **It fails**: it cannot be started, runs past its timeout, or writes more than 1 MiB to stdout or to stderr. The
  process tree is killed at once, its output is discarded and no move is read from it. The reason stands in for
  the output: `timed out`, `output over 1 MiB`, one of the batch-file messages above, or
  `could not start <file name>: <system message>`.

A failed attempt counts as one of the two attempts. "The process tree" is the agent and every process it started
that the OS can still trace: its process group on POSIX; on Windows, a job object or `taskkill /T`, which cannot
reach a process whose parent has already exited. `taskkill` runs from `%SystemRoot%\System32`, never from PATH;
a SystemRoot that is unset or not absolute (neither a drive and a root nor a UNC share) counts as `C:\Windows`, so
a `taskkill.exe` in the working directory never runs. Whatever becomes of `taskkill`, the agent itself is always
killed. The C# port is the one exception: .NET can start a process in a
new group only on Windows, so on POSIX it kills the agent and the descendants it can still reach through parent
links, and a child whose parent has exited survives (`docs/ENGINEERING.md`, Gaps).

Agent output is hostile input, so it is cleaned before it is parsed or shown. Bytes that are not UTF-8 are
decoded as U+FFFD, one per maximal invalid subsequence (the Unicode Standard's recommended practice). CSI
sequences (`\x1b\[[0-?]*[ -/]*[@-~]`, private and intermediate bytes included) and OSC sequences
(`\x1b\][^\x07\x1b]*(\x07|\x1b\\)?`) are removed. Then every remaining C0 or C1 control character and DEL
(U+0000-U+001F, U+007F-U+009F, newlines and tabs included) becomes a space, and so does every other Unicode
White_Space character: U+00A0, U+1680, U+2000-U+200A, U+2028, U+2029, U+202F, U+205F and U+3000. After cleaning,
U+0020 is the only space, so no port depends on its language's own idea of whitespace.

Parse the cleaned output: find the first `MOVE:` (any case) followed, after any spaces, by a run of non-space
characters, and take that run. Match it as a line of human input is matched (see "Human input": the decorations
`*`, `` ` ``, `"`, `'`, `.` and trailing `+`/`#` dropped, `0-0` read as `O-O`, the UCI in any case). On no match: retry once; then print `<id> did not answer with a legal move (<snippet>); the engine plays instead.` and
play the engine move. The snippet is the last attempt's cleaned output (or its failure reason) with each run of
spaces collapsed to one, trimmed, and cut to its first 120 characters (code points). Before asking an agent, the
game prints `<name> is thinking...`; engine moves are not announced in advance. Every computer move is announced
as `<who> plays <SAN>`, where `<who>` is the agent's name, or `Gnomus engine` when the engine moved (including
fallbacks).

## About and no-agent text (same wording as the web, iOS and Android settings)

`about` (in game) and `--about` print exactly:

```
gnomus chess - https://github.com/agentic-work/gnomuschess
  https://gnomus.ai - What do you want to make?
```

When no agent is installed (every agent `missing`), the game start and `--agents` also print:
`No AI coding agent CLI found (Claude Code, Codex CLI or Gemini CLI)`
The game start banner ends with `Type 'about' for more.`
