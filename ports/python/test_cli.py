"""The command line of ports/SPEC.md: output, exit status and usage errors."""

from __future__ import annotations

import contextlib
import errno
import io
import os
import runpy
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from gnomuschess import ABOUT, NO_AGENT, USAGE, _silence_stdout, main
from spec_fixtures import BACK_RANK_MATE

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "gnomuschess.py")
KIWIPETE = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"


def outside_any_agent(**overrides: str) -> dict[str, str]:
    """Copy the real environment minus CLAUDECODE (the tests may run inside an agent) and apply the overrides."""
    return {**{k: v for k, v in os.environ.items() if k != "CLAUDECODE"}, **overrides}


def cli(*argv: str, stdin: str = "") -> tuple[int, str, str]:
    """Run main() in-process with no agents installed; return (exit status, stdout, stderr)."""
    out, err = io.StringIO(), io.StringIO()
    with (
        tempfile.TemporaryDirectory() as empty,
        mock.patch.dict(os.environ, outside_any_agent(PATH=empty, HOME=empty, USERPROFILE=empty), clear=True),
        mock.patch("sys.stdin", io.StringIO(stdin)),
        contextlib.redirect_stdout(out),
        contextlib.redirect_stderr(err),
    ):
        try:
            status = main(list(argv))
        except SystemExit as exit_:
            status = exit_.code if isinstance(exit_.code, int) else 1
    return status, out.getvalue(), err.getvalue()


class Output(unittest.TestCase):
    def test_about(self) -> None:
        self.assertEqual(cli("--about"), (0, ABOUT + "\n", ""))

    def test_perft_defaults_to_the_start_position(self) -> None:
        self.assertEqual(cli("--perft", "2"), (0, "400\n", ""))

    def test_perft_takes_the_fen_quoted_or_as_separate_words(self) -> None:
        self.assertEqual(cli("--perft", "2", KIWIPETE), (0, "2039\n", ""))
        self.assertEqual(cli("--perft", "2", *KIWIPETE.split()), (0, "2039\n", ""))

    def test_bestmove_prints_uci(self) -> None:
        self.assertEqual(cli("--bestmove", "2", BACK_RANK_MATE), (0, "a1a8\n", ""))

    def test_bestmove_takes_the_fen_as_separate_words(self) -> None:
        self.assertEqual(cli("--bestmove", "2", *BACK_RANK_MATE.split()), (0, "a1a8\n", ""))

    def test_a_word_after_the_fen_is_part_of_it(self) -> None:
        for command in ("--perft", "--bestmove"):
            with self.subTest(command=command):
                self.assertEqual(cli(command, "1", BACK_RANK_MATE, "extra"), (2, "", "gnomuschess: bad FEN\n"))

    def test_bestmove_without_a_legal_move_prints_none(self) -> None:
        self.assertEqual(cli("--bestmove", "2", "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"), (0, "(none)\n", ""))

    def test_agents_lists_every_agent_and_says_when_none_is_installed(self) -> None:
        self.assertEqual(cli("--agents"), (0, f"claude missing -\ncodex missing -\ngemini missing -\n{NO_AGENT}\n", ""))

    def test_agents_shows_path_status_and_activity(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            bin_dir, home = os.path.join(root, "bin"), os.path.join(root, "home")
            os.makedirs(os.path.join(home, ".claude"))
            os.mkdir(bin_dir)
            claude = os.path.join(bin_dir, "claude" + (".exe" if os.name == "nt" else ""))
            with open(claude, "w", encoding="utf-8"):
                pass
            os.chmod(claude, stat.S_IRWXU)
            out = io.StringIO()
            env = {"PATH": bin_dir, "HOME": home, "USERPROFILE": home, "CLAUDECODE": "1"}
            with mock.patch.dict(os.environ, outside_any_agent(**env), clear=True), contextlib.redirect_stdout(out):
                self.assertEqual(main(["--agents"]), 0)
        self.assertEqual(out.getvalue(), f"claude ready active {claude}\ncodex missing -\ngemini missing -\n")


class Parsing(unittest.TestCase):
    def test_a_blank_fen_counts_the_start_position(self) -> None:
        for blank in ("", "  "):
            with self.subTest(fen=blank):
                self.assertEqual(cli("--perft", "1", blank), (0, "20\n", ""))

    def test_the_largest_depth_is_99(self) -> None:
        self.assertEqual(cli("--perft", "99", "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"), (0, "0\n", ""))

    def test_reading_stops_at_the_first_command(self) -> None:
        self.assertEqual(cli("--about", "--color", "x"), (0, ABOUT + "\n", ""))

    def test_an_option_after_depth_is_part_of_the_fen(self) -> None:
        for option in ("--about", "--depth"):
            with self.subTest(option=option):
                self.assertEqual(cli("--perft", "1", option, "2"), (2, "", "gnomuschess: bad FEN\n"))

    def test_help_prints_the_usage_to_stdout(self) -> None:
        for flag in ("-h", "--help"):
            with self.subTest(flag=flag):
                self.assertEqual(cli(flag), (0, USAGE + "\n", ""))


class UsageErrors(unittest.TestCase):
    def test_depth_must_be_a_whole_number_from_1_to_99(self) -> None:
        for argv in (
            ("--perft", "0"),
            ("--perft", "100"),
            ("--perft", "99999999999999999999"),
            ("--perft", "+2"),
            ("--perft", "x"),
            ("--perft", "-1"),
            ("--perft", "\N{SUPERSCRIPT TWO}"),
            ("--perft",),
            ("--bestmove", "1.5", BACK_RANK_MATE),
        ):
            with self.subTest(argv=argv):
                status, out, err = cli(*argv)
                self.assertEqual((status, out), (2, ""))
                self.assertIn("DEPTH must be a whole number from 1 to 99", err)

    def test_bad_fen_exits_2_with_a_message_on_stderr(self) -> None:
        for argv in (("--perft", "1", "8/8 w - -"), ("--bestmove", "1", "4k3/8/8/8/8/8/8/r3K3 b - - 0 1")):
            with self.subTest(argv=argv):
                self.assertEqual(cli(*argv), (2, "", "gnomuschess: bad FEN\n"))

    def test_bad_option_values_even_before_a_command(self) -> None:
        for argv in (
            ("--depth", "9"),
            ("--color", "x"),
            ("--color", "x", "--about"),
            ("--color", "W", "--perft", "1"),
            ("--depth", "9", "--about"),
            ("--color",),
            ("--bestmove", "1"),
            ("--bestmove", "1", "  "),
            ("--perft=2",),
            ("--bogus", "--about"),
        ):
            with self.subTest(argv=argv):
                status, out, _ = cli(*argv)
                self.assertEqual((status, out), (2, ""))

    def test_an_opponent_that_cannot_play(self) -> None:
        cases = {"gemini": "gemini is not installed (see --agents)\n", "": "unknown opponent ''\n"}
        for opponent, message in cases.items():
            with self.subTest(opponent=opponent):
                self.assertEqual(cli("--opponent", opponent), (2, NO_AGENT + "\n", message))


class Interrupt(unittest.TestCase):
    def test_ctrl_c_ends_the_program_with_status_130_and_no_traceback(self) -> None:
        with mock.patch("gnomuschess.play", side_effect=KeyboardInterrupt):
            status, out, err = cli("--opponent", "engine")
        self.assertEqual((status, err), (130, ""))
        self.assertEqual(out, "\n")


class Game(unittest.TestCase):
    def test_piped_game_plays_until_input_ends(self) -> None:
        status, out, err = cli("--color", "b", "--opponent", "engine", "--depth", "1", stdin="e5\n")
        self.assertEqual((status, err), (0, ""))
        lines = out.split("\n")
        self.assertEqual(lines[0], NO_AGENT)
        self.assertTrue(lines[1].startswith("You are Black against Gnomus engine. Type a move"))
        self.assertEqual(sum(line.startswith("Gnomus engine plays ") for line in lines), 2)

    def test_a_game_without_colour_or_opponent_asks_for_both_from_piped_input_too(self) -> None:
        status, out, _ = cli("--depth", "1", stdin="b\n\n")
        self.assertEqual(status, 0)
        questions = f"Play White or Black? [w/b] {NO_AGENT}\nOpponents:\n  engine   Gnomus engine\nChoose [engine]: "
        self.assertTrue(out.startswith(questions + "You are Black against Gnomus engine."))

    def test_a_colour_alone_still_asks_for_the_opponent(self) -> None:
        _, out, _ = cli("--color", "b", "--depth", "1")
        opponents = "Opponents:\n  engine   Gnomus engine\nChoose [engine]: "
        self.assertTrue(out.startswith(f"{NO_AGENT}\n{opponents}You are Black"))


class BrokenPipe(io.TextIOBase):
    """A stdout whose reader has gone away."""

    def write(self, _text: str) -> int:
        raise BrokenPipeError(errno.EPIPE, "Broken pipe")


class OutputBoundary(unittest.TestCase):
    def test_output_is_utf8_whatever_the_locale_and_unencodable_text_is_escaped(self) -> None:
        cases = {
            "CJK and an emoji": "\N{CJK UNIFIED IDEOGRAPH-4E2D} \N{GRINNING FACE}",
            "a lone surrogate": "a" + chr(0xDCFF),
        }
        for reason, text in cases.items():
            with self.subTest(reason):
                raw = io.BytesIO()
                stdout = io.TextIOWrapper(raw, encoding="cp1252", newline="\n")
                self.addCleanup(stdout.close)
                with mock.patch("sys.stdout", stdout), mock.patch("gnomuschess.ABOUT", text):
                    self.assertEqual(main(["--about"]), 0)
                stdout.flush()
                self.assertEqual(raw.getvalue(), text.encode("utf-8", "backslashreplace") + b"\n")

    def test_lines_end_with_a_line_feed_alone_even_where_the_platform_ends_them_with_crlf(self) -> None:
        stdout_bytes, stderr_bytes = io.BytesIO(), io.BytesIO()
        stdout = io.TextIOWrapper(stdout_bytes, encoding="utf-8", newline="\r\n")
        stderr = io.TextIOWrapper(stderr_bytes, encoding="utf-8", newline="\r\n")
        self.addCleanup(stdout.close)
        self.addCleanup(stderr.close)
        with mock.patch("sys.stdout", stdout), mock.patch("sys.stderr", stderr):
            main(["--about"])
            main(["--perft", "1", "e4"])
        stdout.flush()
        stderr.flush()
        self.assertEqual(stdout_bytes.getvalue(), f"{ABOUT}\n".encode())
        self.assertEqual(stderr_bytes.getvalue(), b"gnomuschess: bad FEN\n")

    def test_stdin_is_read_as_utf8_whatever_the_locale(self) -> None:
        beyond_latin_1 = "\N{LATIN SMALL LETTER E WITH ACUTE}\N{CJK UNIFIED IDEOGRAPH-4E2D}"
        cases = {
            "text beyond Latin-1": (f"{beyond_latin_1}\n".encode(), beyond_latin_1),
            "a byte that is not UTF-8": (b"\x81\n", "\N{REPLACEMENT CHARACTER}"),
        }
        for reason, (line, echoed) in cases.items():
            with self.subTest(reason):
                result = subprocess.run(  # noqa: S603 - this Python running the port itself
                    [sys.executable, SCRIPT, "--opponent", "engine", "--depth", "1"],
                    input=line + b"quit\n",
                    capture_output=True,
                    env=outside_any_agent(PYTHONIOENCODING="cp1252"),
                    check=False,
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(f"Not a legal move: {echoed}.".encode(), result.stdout)

    def test_a_failed_stdout_is_pointed_at_the_null_device(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "stdout")
            with open(path, "w", encoding="utf-8") as stdout, mock.patch("sys.stdout", stdout):
                _silence_stdout()
                stdout.write("lost")
            with open(path, encoding="utf-8") as written:
                self.assertEqual(written.read(), "")

    def test_a_closed_stdout_is_one_line_on_stderr_and_status_1(self) -> None:
        err = io.StringIO()
        with mock.patch("sys.stdout", BrokenPipe()), contextlib.redirect_stderr(err):
            self.assertEqual(main(["--perft", "1"]), 1)
        self.assertEqual(err.getvalue(), "gnomuschess: [Errno 32] Broken pipe\n")

    def test_a_closed_pipe_ends_the_real_program_without_an_interpreter_message(self) -> None:
        with subprocess.Popen(  # noqa: S603 - this Python running the port itself
            [sys.executable, SCRIPT, "--perft", "4"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        ) as process:
            assert process.stdout is not None
            assert process.stderr is not None
            process.stdout.close()
            err = process.stderr.read()
            self.assertEqual(process.wait(), 1)
        self.assertEqual(len(err.splitlines()), 1, err)
        self.assertTrue(err.startswith("gnomuschess: "), err)


class Script(unittest.TestCase):
    def test_runs_as_a_program(self) -> None:
        result = subprocess.run(  # noqa: S603 - this Python running the port itself
            [sys.executable, SCRIPT, "--perft", "2"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "400\n", ""))

    def test_refused_input_never_shows_a_traceback(self) -> None:
        for argv in (("--perft", "99999999999999999999"), ("--perft", "1", "4k3/8/4K3/3P4/8/8/8/8 w - e6 0 1")):
            with self.subTest(argv=argv):
                result = subprocess.run(  # noqa: S603 - this Python running the port itself
                    [sys.executable, SCRIPT, *argv],
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual((result.returncode, result.stdout), (2, ""))
                self.assertNotIn("Traceback", result.stderr)

    def test_main_guard_exits_with_the_status(self) -> None:
        with (
            mock.patch("sys.argv", [SCRIPT, "--about"]),
            contextlib.redirect_stdout(io.StringIO()),
            self.assertRaises(SystemExit) as exit_,
        ):
            runpy.run_path(SCRIPT, run_name="__main__")
        self.assertEqual(exit_.exception.code, 0)


if __name__ == "__main__":
    unittest.main()
