"""Agent opponents: detection, the prompt, reply parsing, npm shims and the sandboxed run (ports/SPEC.md).

Agents are always faked (an injected run, or a Python child process); no test ever starts a real agent CLI.
"""

from __future__ import annotations

import json
import os
import re
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from typing import TYPE_CHECKING
from unittest import mock

import gnomuschess
from gnomuschess import (
    MAX_OUTPUT_BYTES,
    OUTPUT_OVER_CAP,
    PIPE_GRACE_S,
    START,
    TIMED_OUT,
    AgentRunError,
    Chess,
    DetectedAgent,
    agent_env,
    agent_move,
    build_prompt,
    clean_output,
    command_for,
    detect_agents,
    find_on_path,
    parse_agent_move,
    run_agent,
    snippet,
)
from spec_fixtures import BACK_RANK_MATE

if TYPE_CHECKING:
    from collections.abc import Callable

CODEX = DetectedAgent("codex", "Codex CLI", "/bin/codex", "ready", active=False)
# Generous bounds for "returned promptly": far below the 60 s the fake agents would otherwise run for.
PROMPT_S = 15.0


def python(script: str) -> tuple[str, list[str]]:
    """Fake an agent CLI: this Python running `script`."""
    return sys.executable, ["-c", script]


def make_file(directory: str, name: str, text: str = "") -> str:
    path = os.path.join(directory, name)
    with open(path, "w", encoding="utf-8") as file:
        file.write(text)
    os.chmod(path, stat.S_IRWXU)
    return path


class Detection(unittest.TestCase):
    HOME = os.path.abspath(os.path.join(os.sep, "home", "player"))  # absolute on Windows too, with its drive

    def detect(
        self, env: dict[str, str], installed: tuple[str, ...], markers: tuple[str, ...] = ()
    ) -> list[DetectedAgent]:
        def which(binary: str, search_path: str) -> str | None:
            self.assertEqual(search_path, env.get("PATH", ""))
            return f"/bin/{binary}" if binary in installed else None

        return detect_agents(env, which, lambda path: os.path.normpath(path) in markers)

    def test_status_is_missing_installed_or_ready(self) -> None:
        env = {"PATH": "/bin", "HOME": self.HOME, "OPENAI_API_KEY": ""}
        agents = self.detect(env, ("claude", "codex"), (os.path.join(self.HOME, ".claude"),))
        self.assertEqual(
            [(a.id, a.status, a.path) for a in agents],
            [
                ("claude", "ready", "/bin/claude"),
                ("codex", "installed", "/bin/codex"),
                ("gemini", "missing", ""),
            ],
        )

    def test_an_auth_env_var_signs_in_and_userprofile_stands_in_for_home(self) -> None:
        env = {"USERPROFILE": self.HOME, "GEMINI_API_KEY": "set"}
        by_id = {
            a.id: a for a in self.detect(env, ("gemini", "codex"), (os.path.join(self.HOME, ".codex", "auth.json"),))
        }
        self.assertEqual((by_id["gemini"].status, by_id["codex"].status), ("ready", "ready"))

    def test_a_home_folder_that_is_not_absolute_finds_no_auth_marker(self) -> None:
        for reason, env in {"unset": {}, "empty": {"HOME": ""}, "relative": {"HOME": "home"}}.items():
            with self.subTest(reason):
                agents = detect_agents(env, lambda binary, _path: f"/bin/{binary}", lambda _path: True)
                self.assertEqual({a.status for a in agents}, {"installed"})

    def test_the_agent_we_run_inside_is_active_and_listed_first(self) -> None:
        agents = self.detect({"CLAUDECODE": "1"}, ("codex", "claude"))
        self.assertEqual([(a.id, a.active) for a in agents], [("claude", True), ("codex", False), ("gemini", False)])

    def test_reads_the_real_environment_by_default(self) -> None:
        with tempfile.TemporaryDirectory() as empty, mock.patch.dict(os.environ, {"PATH": empty, "HOME": empty}):
            self.assertEqual({a.status for a in detect_agents()}, {"missing"})


class PathLookup(unittest.TestCase):
    def test_finds_a_binary_in_an_absolute_entry(self) -> None:
        with tempfile.TemporaryDirectory() as bin_dir:
            exe = make_file(bin_dir, "claude.exe")
            self.assertEqual(find_on_path("claude", os.pathsep.join(["", bin_dir]), (".exe",)), exe)

    def test_skips_relative_entries_even_when_they_name_the_binary_folder(self) -> None:
        with tempfile.TemporaryDirectory() as parent:
            bin_dir = os.path.join(parent, "bin")
            os.mkdir(bin_dir)
            make_file(bin_dir, "claude")
            here = os.getcwd()
            os.chdir(parent)
            try:
                self.assertIsNone(find_on_path("claude", "bin", ("",)))
            finally:
                os.chdir(here)

    def test_tries_extensions_in_the_given_order(self) -> None:
        with tempfile.TemporaryDirectory() as bin_dir:
            exe, cmd = make_file(bin_dir, "codex.exe"), make_file(bin_dir, "codex.cmd")
            self.assertEqual(find_on_path("codex", bin_dir, (".exe", ".cmd")), exe)
            self.assertEqual(find_on_path("codex", bin_dir, (".cmd", ".exe")), cmd)

    def test_a_directory_is_not_a_binary(self) -> None:
        with tempfile.TemporaryDirectory() as bin_dir:
            os.mkdir(os.path.join(bin_dir, "gemini"))
            self.assertIsNone(find_on_path("gemini", bin_dir, ("",)))

    @unittest.skipIf(os.name == "nt", "Windows has no execute bit")
    def test_a_file_without_the_execute_bit_is_not_a_binary(self) -> None:
        with tempfile.TemporaryDirectory() as bin_dir:
            os.chmod(make_file(bin_dir, "gemini"), 0o644)
            self.assertIsNone(find_on_path("gemini", bin_dir, ("",)))

    def test_node_for_npm_shims_must_be_a_real_executable(self) -> None:
        with tempfile.TemporaryDirectory() as bin_dir, mock.patch.dict(os.environ, {"PATH": bin_dir}):
            make_file(bin_dir, "node.cmd")
            self.assertIsNone(gnomuschess.node_on_path())
            node = make_file(bin_dir, "node" + gnomuschess.NODE_EXTENSIONS[0])
            self.assertEqual(gnomuschess.node_on_path(), node)


class Prompt(unittest.TestCase):
    def test_start_position_prompt_is_the_spec_text(self) -> None:
        self.assertEqual(
            build_prompt(Chess(), []),
            "You are playing chess as White in a game against a human. Do not use any tools.\n"
            f"Position (FEN): {START}\n"
            "Moves so far: (none)\n"
            "Legal moves: Nc3, Na3, Nh3, Nf3, a3, a4, b3, b4, c3, c4, d3, d4, e3, e4, f3, f4, g3, g4, h3, h4\n"
            "Reply with exactly one line: MOVE: <one move copied from the legal moves list>",
        )

    def test_black_prompt_lists_the_history_space_separated(self) -> None:
        game = Chess("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1")
        lines = build_prompt(game, ["e4"]).split("\n")
        self.assertEqual(lines[0], "You are playing chess as Black in a game against a human. Do not use any tools.")
        self.assertEqual(lines[2], "Moves so far: e4")
        prompt = build_prompt(game, ["e4", "e5", "Nf3"])
        self.assertIn("\nMoves so far: e4 e5 Nf3\n", prompt)


# The hostile reply every suite and evals/ share: a title-setting OSC, alternate-screen and clear-screen CSIs, an
# 8-bit CSI, BEL characters and a private-mode CSI inside the move itself.
HOSTILE_REPLY = "\x1b]0;pwned title\x07 hello \x1b[?1049h\x1b[2J \x9b31m bell\x07 MOVE: \x1b[?25he4"


PARSED_REPLIES = {
    "SAN": ("MOVE: Nf3", START, "g1f3"),
    "UCI": ("MOVE: d2d4", START, "d2d4"),
    "UCI in capitals": ("MOVE: D2D4", START, "d2d4"),
    "lower-case marker": ("move: e4", START, "e2e4"),
    "ANSI colour and markdown": ("\x1b[2mauto\x1b[0m\nMOVE: **Nf3**.", START, "g1f3"),
    "quoted": ("MOVE: `e4`", START, "e2e4"),
    "check mark optional": ("MOVE: Ra8", BACK_RANK_MATE, "a1a8"),
    "mate mark kept": ("MOVE: Ra8#", BACK_RANK_MATE, "a1a8"),
    "first marker wins": ("MOVE: e4\nMOVE: d4", START, "e2e4"),
    "castling with zeros": ("MOVE: 0-0", "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1g1"),
    "long castling with zeros": ("MOVE: 0-0-0", "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1c1"),
    "the shared hostile reply": (HOSTILE_REPLY, START, "e2e4"),
    "a control character before the move": ("MOVE:\x07e4", START, "e2e4"),
    "a no-break space after the marker": ("MOVE:\N{NO-BREAK SPACE}e4", START, "e2e4"),
    "an ideographic space after the marker": ("MOVE:\N{IDEOGRAPHIC SPACE}e4", START, "e2e4"),
    "a no-break space ending the move": ("MOVE: e4\N{NO-BREAK SPACE}please", START, "e2e4"),
}


REFUSED_REPLIES = {
    "illegal move": "MOVE: e5",
    "no marker": "You've hit your weekly limit",
    "marker with nothing after it": "MOVE:",
    "marker inside a word list": "the MOVE is e4",
    "a byte order mark, which is no space, inside the move": "MOVE: \N{ZERO WIDTH NO-BREAK SPACE}e4",
}


class ReplyParsing(unittest.TestCase):
    def test_reads_a_legal_move_after_the_marker(self) -> None:
        for reason, (reply, fen, uci) in PARSED_REPLIES.items():
            with self.subTest(reason):
                move = parse_agent_move(reply, Chess(fen))
                self.assertEqual(move.uci() if move else None, uci)

    def test_anything_else_is_no_move(self) -> None:
        for reason, reply in REFUSED_REPLIES.items():
            with self.subTest(reason):
                self.assertIsNone(parse_agent_move(reply, Chess()))


class Cleaning(unittest.TestCase):
    def test_escape_sequences_go_and_control_characters_become_spaces(self) -> None:
        self.assertEqual(clean_output(HOSTILE_REPLY), " hello   31m bell  MOVE: e4")

    def test_an_unterminated_csi_is_not_a_sequence(self) -> None:
        self.assertEqual(clean_output("tail\x1b[12"), "tail [12")

    def test_an_osc_ended_by_string_terminator_goes_whole(self) -> None:
        self.assertEqual(clean_output("\x1b]8;;https://x\x1b\\link"), "link")

    def test_every_unicode_white_space_character_becomes_a_space_and_nothing_else(self) -> None:
        spaces = "".join(map(chr, (0xA0, 0x1680, 0x2000, 0x2005, 0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000)))
        self.assertEqual(clean_output(f"a{spaces}b"), "a" + " " * len(spaces) + "b")
        not_spaces = "\N{ZERO WIDTH NO-BREAK SPACE}\N{ZERO WIDTH SPACE}"
        self.assertEqual(clean_output(f"a{not_spaces}b"), f"a{not_spaces}b")

    def test_the_snippet_collapses_runs_of_spaces(self) -> None:
        self.assertEqual(snippet(HOSTILE_REPLY), "hello 31m bell MOVE: e4")
        self.assertEqual(snippet("a\N{NO-BREAK SPACE} \N{IDEOGRAPHIC SPACE}b"), "a b")

    def test_the_snippet_is_at_most_120_characters(self) -> None:
        self.assertEqual(snippet("x" * 300), "x" * 120)


class NpmShims(unittest.TestCase):
    SHIM = '@ECHO off\r\nSET dp0=%~dp0\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n'
    NODE = os.path.join(os.sep, "node", "node.exe")

    def test_a_native_binary_runs_as_is(self) -> None:
        self.assertEqual(command_for("/bin/claude", ["-p", "x"]), ["/bin/claude", "-p", "x"])

    def test_an_npm_shim_runs_its_js_target_with_node(self) -> None:
        for name in ("codex.cmd", "CODEX.CMD", "codex.bat"):
            with self.subTest(name):
                shim = os.path.join(os.sep, "npm", name)
                argv = command_for(shim, ["exec", "line1\nline2 <x>"], lambda _: self.SHIM, lambda: self.NODE)
                target = os.path.join(os.sep, "npm", "node_modules\\@openai\\codex\\bin\\codex.js")
                self.assertEqual(argv, [self.NODE, target, "exec", "line1\nline2 <x>"])

    def test_other_batch_files_are_refused_by_file_name(self) -> None:
        batch = os.path.join(os.sep, "tools", "claude.bat")
        message = "^claude.bat is a batch file gnomus chess cannot run safely; install the CLI's native binary$"
        with self.assertRaisesRegex(AgentRunError, message):
            command_for(batch, [], lambda _: "echo hi", lambda: self.NODE)

    def test_a_shim_that_cannot_be_read_is_refused_like_any_batch_file(self) -> None:
        def unreadable(path: str) -> str:
            raise PermissionError(13, "Permission denied", path)

        with self.assertRaisesRegex(AgentRunError, "^codex.cmd is a batch file"):
            command_for(os.path.join(os.sep, "npm", "codex.cmd"), [], unreadable, lambda: self.NODE)

    def test_a_shim_without_node_is_refused(self) -> None:
        with self.assertRaisesRegex(AgentRunError, "^node is not on PATH, so the npm shim cannot run$"):
            command_for("C:/npm/codex.cmd", [], lambda _: self.SHIM, lambda: None)


class Environment(unittest.TestCase):
    def test_drops_only_the_inside_an_agent_markers(self) -> None:
        self.assertEqual(agent_env({"CLAUDECODE": "1", "PATH": "x", "GC_KEEP": "yes"}), {"PATH": "x", "GC_KEEP": "yes"})

    def test_copies_the_real_environment_by_default(self) -> None:
        with mock.patch.dict(os.environ, {"CLAUDECODE": "1", "GC_KEEP": "yes"}):
            env = agent_env()
        self.assertEqual((env.get("CLAUDECODE"), env.get("GC_KEEP")), (None, "yes"))


class TreeKill(unittest.TestCase):
    def test_taskkill_comes_from_system_root_or_c_windows_when_it_is_not_absolute(self) -> None:
        cases = {
            "D:\\Win": "D:\\Win\\System32\\taskkill.exe",
            "\\\\host\\share\\Win": "\\\\host\\share\\Win\\System32\\taskkill.exe",
            None: "C:\\Windows\\System32\\taskkill.exe",
            "": "C:\\Windows\\System32\\taskkill.exe",
            "Windows": "C:\\Windows\\System32\\taskkill.exe",
            "System32\\..": "C:\\Windows\\System32\\taskkill.exe",
            "\\Windows": "C:\\Windows\\System32\\taskkill.exe",
            "D:Windows": "C:\\Windows\\System32\\taskkill.exe",
        }
        for system_root, expected in cases.items():
            with self.subTest(system_root=system_root):
                self.assertEqual(gnomuschess.taskkill_path(system_root), expected)

    @unittest.skipUnless(os.name == "nt", "taskkill exists only on Windows")
    def test_the_agent_is_killed_even_when_taskkill_cannot_start(self) -> None:
        process = subprocess.Popen(
            [sys.executable, "-c", "import time;time.sleep(60)"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        with (
            tempfile.TemporaryDirectory() as empty_root,
            mock.patch.object(gnomuschess, "TASKKILL", os.path.join(empty_root, "taskkill.exe")),
            self.assertRaises(FileNotFoundError),
        ):
            gnomuschess.collect_output(process, 0.1)
        self.assertIsNotNone(process.wait(PROMPT_S))


class AgentProcess(unittest.TestCase):
    def test_runs_in_a_fresh_empty_folder_without_inside_markers(self) -> None:
        script = (
            "import os,json;"
            "print(json.dumps([os.getcwd(),os.listdir('.'),os.environ.get('CLAUDECODE'),os.environ.get('GC_KEEP')]))"
        )
        with mock.patch.dict(os.environ, {"CLAUDECODE": "1", "GC_KEEP": "yes"}):
            cwd, files, inside, keep = json.loads(run_agent(*python(script)))
        self.assertNotEqual(os.path.realpath(cwd), os.path.realpath(os.getcwd()))
        self.assertEqual((files, inside, keep), ([], None, "yes"))
        self.assertFalse(os.path.exists(cwd))

    def test_output_is_stdout_then_stderr_never_interleaved(self) -> None:
        script = "import sys;sys.stderr.write('MOVE: e4 (echoed prompt)\\n');sys.stderr.flush();print('MOVE: d4')"
        self.assertEqual(run_agent(*python(script)), "MOVE: d4\nMOVE: e4 (echoed prompt)\n")

    def test_output_is_utf8_with_universal_newlines(self) -> None:
        script = "import sys;sys.stdout.buffer.write(b'MOVE: e4\\r\\nok\\r\\xff')"
        self.assertEqual(run_agent(*python(script)), "MOVE: e4\nok\n\N{REPLACEMENT CHARACTER}")

    def test_each_maximal_invalid_utf8_subsequence_is_one_replacement_character(self) -> None:
        # A truncated four-byte sequence, an encoded surrogate, an overlong NUL and a byte no UTF-8 uses.
        script = r"import sys;sys.stdout.buffer.write(b'a\xf0\x9f\x98b\xed\xa0\x80c\xc0\x80d\xffe')"
        replaced = "a?b???c??d?e".replace("?", "\N{REPLACEMENT CHARACTER}")
        self.assertEqual(run_agent(*python(script)), replaced)

    def test_stdin_is_closed(self) -> None:
        self.assertEqual(run_agent(*python("import sys;print(repr(sys.stdin.read()))")), "''\n")

    def test_a_binary_that_cannot_start_is_an_error(self) -> None:
        missing = os.path.join(tempfile.gettempdir(), "no-such-agent-cli")
        with self.assertRaisesRegex(AgentRunError, "^could not start no-such-agent-cli: "):
            run_agent(missing, ["-p", "x"])

    def test_an_unreadable_shim_is_refused_as_a_batch_file(self) -> None:
        missing = os.path.join(tempfile.gettempdir(), "no-such-agent-cli.cmd")
        with self.assertRaisesRegex(AgentRunError, "^no-such-agent-cli.cmd is a batch file"):
            run_agent(missing, [])

    def test_an_agent_that_exits_with_an_error_status_still_has_its_output_read(self) -> None:
        self.assertEqual(run_agent(*python("import sys;print('MOVE: e4');sys.exit(3)")), "MOVE: e4\n")

    def test_a_shim_error_is_reported_before_anything_runs(self) -> None:
        with tempfile.TemporaryDirectory() as bin_dir:
            shim = make_file(bin_dir, "claude.bat", "@echo off\r\necho MOVE: e4\r\n")
            with self.assertRaisesRegex(AgentRunError, "is a batch file"):
                run_agent(shim, [])

    def test_a_slow_agent_times_out(self) -> None:
        started = time.monotonic()
        with self.assertRaisesRegex(AgentRunError, f"^{re.escape(TIMED_OUT)}$"):
            run_agent(*python("import time;time.sleep(60)"), timeout=0.5)
        self.assertLess(time.monotonic() - started, PROMPT_S)

    def test_a_timeout_kills_the_agents_children_too(self) -> None:
        process = subprocess.Popen(  # noqa: S603 - this Python running a fixed script
            [sys.executable, "-c", SPAWNS_A_LISTENING_CHILD],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True,
        )
        assert process.stdout is not None
        port = int(process.stdout.readline())
        self.assertTrue(accepts_connections(port))
        with self.assertRaises(AgentRunError):
            gnomuschess.collect_output(process, 0.1)
        self.assertTrue(eventually(lambda: not accepts_connections(port)))

    def test_ctrl_c_while_waiting_kills_the_agents_tree_and_propagates(self) -> None:
        process = subprocess.Popen(  # noqa: S603 - this Python running a fixed script
            [sys.executable, "-c", SPAWNS_A_LISTENING_CHILD],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True,
        )
        assert process.stdout is not None
        port = int(process.stdout.readline())
        with mock.patch.object(process, "wait", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            gnomuschess.collect_output(process, 60.0)
        self.assertTrue(eventually(lambda: not accepts_connections(port)))
        subprocess.Popen.wait(process, PROMPT_S)

    def test_children_holding_the_pipes_cannot_stall_the_game(self) -> None:
        script = (
            "import subprocess,sys;"
            "subprocess.Popen([sys.executable,'-c','import time;time.sleep(20)']);"
            "print('MOVE: e4')"
        )
        started = time.monotonic()
        self.assertEqual(run_agent(*python(script)), "MOVE: e4\n")
        self.assertLess(time.monotonic() - started, PIPE_GRACE_S + PROMPT_S)

    def test_both_pipes_share_one_grace_period(self) -> None:
        # The grandchild holds stdout and stderr; one grace each, one after the other, would take twice as long.
        script = "import subprocess,sys;subprocess.Popen([sys.executable,'-c','import time;time.sleep(20)'])"
        started = time.monotonic()
        run_agent(*python(script))
        self.assertLess(time.monotonic() - started, PIPE_GRACE_S * 1.5)

    @unittest.skipIf(os.name == "nt", "an orphaned grandchild is outside any tree taskkill can find")
    def test_children_left_holding_the_pipes_are_killed(self) -> None:
        script = SPAWNS_A_LISTENING_CHILD.replace("time.sleep(60)", "")
        port = int(run_agent(*python(script)))
        self.assertTrue(eventually(lambda: not accepts_connections(port)))

    def test_output_beyond_the_cap_fails_the_run_and_stops_the_agent_at_once(self) -> None:
        script = "import sys,time;sys.stdout.write('x'*(3<<20));sys.stdout.flush();time.sleep(60)"
        started = time.monotonic()
        with self.assertRaisesRegex(AgentRunError, f"^{re.escape(OUTPUT_OVER_CAP)}$"):
            run_agent(*python(script))
        self.assertLess(time.monotonic() - started, PROMPT_S)

    def test_exactly_the_cap_is_kept_and_one_byte_more_fails(self) -> None:
        def writes(count: int) -> tuple[str, list[str]]:
            return python(f"import sys;sys.stdout.write('x'*{count})")

        self.assertEqual(run_agent(*writes(MAX_OUTPUT_BYTES)), "x" * MAX_OUTPUT_BYTES)
        with self.assertRaisesRegex(AgentRunError, f"^{re.escape(OUTPUT_OVER_CAP)}$"):
            run_agent(*writes(MAX_OUTPUT_BYTES + 1))


SPAWNS_A_LISTENING_CHILD = """
import subprocess, sys, time
listener = '''
import socket
server = socket.socket()
server.bind(("127.0.0.1", 0))
server.listen()
server.settimeout(60)
print(server.getsockname()[1], flush=True)
while True:  # accept and drop, so a full backlog never passes for a dead listener
    server.accept()[0].close()
'''
subprocess.Popen([sys.executable, "-c", listener])
time.sleep(60)
"""


def accepts_connections(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=PROMPT_S):
            return True
    except OSError:
        return False


def eventually(condition: Callable[[], bool]) -> bool:
    """Whether `condition` holds within PROMPT_S: a killed process closes its sockets asynchronously."""
    deadline = time.monotonic() + PROMPT_S
    while not condition():
        if time.monotonic() > deadline:
            return False
    return True


class AgentMove(unittest.TestCase):
    def test_retries_once_after_an_answer_without_a_legal_move(self) -> None:
        calls: list[tuple[str, list[str], float]] = []

        def run(path: str, args: list[str], timeout: float) -> str:
            calls.append((path, args, timeout))
            return "hm" if len(calls) == 1 else "MOVE: e4"

        move, output = agent_move(CODEX, Chess(), [], run)
        self.assertEqual((move.uci() if move else None, output), ("e2e4", "MOVE: e4"))
        self.assertEqual([(path, args[0], len(args)) for path, args, _ in calls], [("/bin/codex", "exec", 2)] * 2)
        self.assertEqual(calls[0][1][1], build_prompt(Chess(), []))

    def test_gives_up_after_two_answers_and_returns_the_last_output(self) -> None:
        replies = iter(["first", "second"])
        move, output = agent_move(CODEX, Chess(), [], lambda _path, _args, _timeout: next(replies))
        self.assertEqual((move, output), (None, "second"))

    def test_a_failed_run_counts_as_an_attempt_and_its_reason_becomes_the_output(self) -> None:
        calls: list[str] = []

        def run(path: str, _args: list[str], _timeout: float) -> str:
            calls.append(path)
            raise AgentRunError(TIMED_OUT)

        self.assertEqual(agent_move(CODEX, Chess(), [], run), (None, TIMED_OUT))
        self.assertEqual(len(calls), 2)

    def test_the_reason_of_a_failed_run_is_never_read_for_a_move(self) -> None:
        def run(*_: object) -> str:
            message = "could not start codex: MOVE: e4"
            raise AgentRunError(message)

        self.assertEqual(agent_move(CODEX, Chess(), [], run), (None, "could not start codex: MOVE: e4"))

    def test_each_attempt_has_its_own_120_second_timeout(self) -> None:
        timeouts: list[float] = []

        def run(_path: str, _args: list[str], timeout: float) -> str:
            timeouts.append(timeout)
            return "no move"

        agent_move(CODEX, Chess(), [], run)
        self.assertEqual(timeouts, [120.0, 120.0])


if __name__ == "__main__":
    unittest.main()
