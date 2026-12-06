"""The terminal game: setup questions, the turn loop, commands, undo and agent fallback."""

from __future__ import annotations

import unittest
from typing import TYPE_CHECKING

from gnomuschess import (
    ABOUT,
    ENGINE_NAME,
    NO_AGENT,
    AskAgent,
    Chess,
    DetectedAgent,
    GameOptions,
    Move,
    Session,
    UnavailableOpponentError,
    agent_move,
    ask_color,
    choose_opponent,
    game_over_text,
    play,
    render,
)

CLAUDE = DetectedAgent("claude", "Claude Code", "/bin/claude", "ready", active=True)
CODEX = DetectedAgent("codex", "Codex CLI", "/bin/codex", "installed", active=False)
GEMINI = DetectedAgent("gemini", "Gemini CLI", "", "missing", active=False)
BANNER_END = "'moves', 'undo', 'help' or 'quit'. Type 'about' for more."
# ports/SPEC.md pins the help line byte for byte.
SPEC_HELP = "Moves: SAN (e4, Nf3, O-O, e8=Q) or UCI (e2e4, e7e8q). Commands: moves, undo, about, help, quit."

if TYPE_CHECKING:
    from collections.abc import Sequence


class Console:
    """Scripted input; every written line is kept. End of the script reads as end of input."""

    def __init__(self, *lines: str) -> None:
        self.lines = list(lines)
        self.prompts: list[str] = []
        self.output: list[str] = []

    def read(self, prompt: str) -> str:
        self.prompts.append(prompt)
        if not self.lines:
            raise EOFError
        return self.lines.pop(0)

    def write(self, text: str) -> None:
        self.output.append(text)

    @property
    def messages(self) -> list[str]:
        return [text for text in self.output if not text.startswith("\n")]

    @property
    def boards(self) -> list[str]:
        return [text[1:] for text in self.output if text.startswith("\n")]


def first(moves: Sequence[Move]) -> Move:
    return moves[0]


def session(
    console: Console,
    human: str = "w",
    fen: str | None = None,
    opponent: DetectedAgent | None = None,
    ask_agent: AskAgent = agent_move,
) -> Session:
    """Set up a depth-1 game whose engine always plays the first of its tied best moves."""
    game = Chess(fen) if fen else Chess()
    return Session(human, opponent, 1, console.read, console.write, pick=first, ask_agent=ask_agent, game=game)


class Setup(unittest.TestCase):
    def test_colour(self) -> None:
        cases: dict[str, tuple[str | None, str | None, tuple[str, ...], str]] = {
            "flag wins": ("b", None, ("w",), "b"),
            "asked when neither option is given": (None, None, ("black",), "b"),
            "an answer starting with capital B is black": (None, None, ("B",), "b"),
            "anything else is white": (None, None, ("x",), "w"),
            "empty answer is white": (None, None, ("",), "w"),
            "end of input is white": (None, None, (), "w"),
            "an opponent given means white without asking": (None, "engine", ("b",), "w"),
        }
        for reason, (color, opponent, answers, expected) in cases.items():
            with self.subTest(reason):
                console = Console(*answers)
                self.assertEqual(ask_color(GameOptions(color, opponent, 1), console.read), expected)
                self.assertEqual(len(console.prompts), int(color is None and opponent is None))

    def test_opponent_by_flag(self) -> None:
        agents = [CLAUDE, CODEX, GEMINI]
        cases = {"engine": None, "auto": CLAUDE, "codex": CODEX, "claude": CLAUDE}
        for flag, expected in cases.items():
            with self.subTest(flag):
                console = Console()
                self.assertEqual(choose_opponent(flag, agents, read=console.read, write=console.write), expected)
                self.assertEqual(console.prompts, [])

    def test_auto_without_a_ready_agent_is_the_engine(self) -> None:
        console = Console()
        self.assertIsNone(choose_opponent("auto", [CODEX, GEMINI], read=console.read, write=console.write))

    def test_an_opponent_that_cannot_play_is_an_error(self) -> None:
        cases = {
            "gemini": r"^gemini is not installed \(see --agents\)$",
            "": r"^unknown opponent ''$",
            "copilot": r"^unknown opponent 'copilot'$",
        }
        for choice, message in cases.items():
            with self.subTest(choice=choice):
                console = Console()
                with self.assertRaisesRegex(UnavailableOpponentError, message):
                    choose_opponent(choice, [CLAUDE, GEMINI], read=console.read, write=console.write)

    def test_the_question_lists_the_engine_and_every_installed_agent_by_id(self) -> None:
        console = Console("codex")
        picked = choose_opponent(None, [CLAUDE, CODEX, GEMINI], read=console.read, write=console.write)
        self.assertEqual(picked, CODEX)
        self.assertEqual(
            console.output,
            [
                "Opponents:\n  engine   Gnomus engine",
                "  claude   Claude Code (ready, active)",
                "  codex    Codex CLI (installed)",
            ],
        )
        self.assertEqual(console.prompts, ["Choose [engine]: "])

    def test_an_answer_that_names_no_listed_opponent_is_the_engine(self) -> None:
        cases = {
            "a number": "1",
            "an empty line": "",
            "an unknown id": "copilot",
            "an agent that is not installed": "gemini",
            "auto, which only --opponent takes": "auto",
            "an id in another case": "Claude",
        }
        for reason, answer in cases.items():
            with self.subTest(reason):
                console = Console(answer)
                agents = [CLAUDE, CODEX, GEMINI]
                self.assertIsNone(choose_opponent(None, agents, read=console.read, write=console.write))

    def test_the_end_of_input_answers_the_engine(self) -> None:
        console = Console()
        self.assertIsNone(choose_opponent(None, [CLAUDE], read=console.read, write=console.write))

    def test_the_question_is_asked_even_when_only_the_engine_can_play(self) -> None:
        console = Console()
        self.assertIsNone(choose_opponent(None, [GEMINI], read=console.read, write=console.write))
        self.assertEqual(
            (console.output, console.prompts),
            (["Opponents:\n  engine   Gnomus engine"], ["Choose [engine]: "]),
        )

    def test_play_announces_when_no_agent_is_installed(self) -> None:
        for agents, announced in (([GEMINI], True), ([CODEX, GEMINI], False)):
            with self.subTest(announced=announced):
                console = Console()
                play(GameOptions("w", "engine", 1), read=console.read, write=console.write, detect=agents.copy)
                self.assertEqual(console.output[0] == NO_AGENT, announced)
                self.assertTrue(console.output[1 if announced else 0].endswith(BANNER_END))


class Turns(unittest.TestCase):
    def test_banner_names_both_sides(self) -> None:
        console = Console()
        session(console, "w").run()
        self.assertEqual(
            console.output[0],
            "You are White against Gnomus engine. Type a move (e4, Nf3, e7e8q), " + BANNER_END,
        )

    def test_the_board_has_white_at_the_bottom_whichever_side_the_human_plays(self) -> None:
        for human in ("w", "b"):
            with self.subTest(human=human):
                console = Console()
                session(console, human).run()
                lines = console.boards[0].split("\n")
                self.assertEqual((lines[0], lines[-2]), ("8  r n b q k b n r", "1  R N B Q K B N R"))

    def test_render_labels_ranks_and_files(self) -> None:
        self.assertEqual(
            render(Chess("4k3/8/8/8/8/8/8/R3K3 w - - 0 1")).split("\n")[-2:],
            ["1  R . . . K . . .", "   a b c d e f g h"],
        )

    def test_commands(self) -> None:
        console = Console("about", "help", "moves", "e9", "e4")
        session(console).run()
        messages = console.messages[1:]
        self.assertEqual(messages[:2], [ABOUT, SPEC_HELP])
        self.assertTrue(messages[2].startswith("Nc3, Na3, Nh3, Nf3, a3, a4"))
        self.assertEqual(messages[3:], ["Not a legal move: e9. Type 'moves' to list them.", "Gnomus engine plays Nc6"])

    def test_quit_words_and_end_of_input_end_the_game(self) -> None:
        for line in ("quit", "exit", None):
            with self.subTest(line=line):
                console = Console(*([line] if line else []))
                session(console).run()
                self.assertEqual((len(console.boards), len(console.prompts)), (1, 1))

    def test_q_alone_is_not_a_quit_word(self) -> None:
        console = Console("q")
        session(console).run()
        self.assertEqual(console.messages[1:], ["Not a legal move: q. Type 'moves' to list them."])

    def test_an_empty_line_does_nothing(self) -> None:
        console = Console("", "  ")
        session(console).run()
        self.assertEqual((console.messages[1:], len(console.prompts)), ([], 3))

    def test_a_line_loses_surrounding_spaces_tabs_and_the_carriage_return_of_a_crlf(self) -> None:
        for reason, line in {"spaces and tabs": " \tNf3\t ", "a CRLF line ending": "Nf3\r"}.items():
            with self.subTest(reason):
                console = Console(line)
                session(console).run()
                self.assertEqual(console.messages[1], "Gnomus engine plays Nc6")

    def test_the_whole_line_names_the_move_and_nothing_else_is_trimmed(self) -> None:
        cases = {"no-break spaces": "\N{NO-BREAK SPACE}Nf3", "a word after the move": "Nf3 please", "a NUL": "Nf3\0"}
        for reason, line in cases.items():
            with self.subTest(reason):
                console = Console(line)
                session(console).run()
                self.assertEqual(console.messages[1], f"Not a legal move: {line}. Type 'moves' to list them.")

    def test_accepts_san_and_uci(self) -> None:
        for text in ("Nf3", "g1f3", " Nf3 "):
            with self.subTest(text=text):
                console = Console(text)
                game_session = session(console)
                game_session.run()
                self.assertEqual(game_session.san_history[0], "Nf3")

    def test_announces_check(self) -> None:
        console = Console()
        session(console, fen="4k3/8/8/8/8/8/8/4K2r w - - 0 1").run()
        self.assertEqual(console.output[2], "Check!")

    def test_game_over(self) -> None:
        cases = {
            "the human is mated": (
                "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3",
                "w",
                "Checkmate. Black wins.",
            ),
            "the engine mates": ("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", "b", "Checkmate. White wins."),
            "stalemate": ("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", "b", "Stalemate. Draw."),
            "draw": ("8/8/4k3/8/8/4K3/8/8 w - - 0 1", "w", "Draw."),
        }
        for reason, (fen, human, last) in cases.items():
            with self.subTest(reason):
                console = Console()
                session(console, human, fen).run()
                self.assertEqual(console.output[-1], last)

    def test_game_over_text(self) -> None:
        self.assertEqual(game_over_text("checkmate", "b"), "Checkmate. White wins.")
        self.assertEqual(game_over_text("stalemate", "w"), "Stalemate. Draw.")
        self.assertEqual(game_over_text("draw", "w"), "Draw.")


class Undo(unittest.TestCase):
    def test_takes_back_a_full_turn_as_white(self) -> None:
        console = Console("e4", "undo")
        session(console).run()
        self.assertEqual(console.boards[-1], render(Chess()))

    def test_before_the_human_moved_as_black_the_engine_replays(self) -> None:
        console = Console("undo")
        session(console, "b").run()
        start = render(Chess())
        self.assertEqual([board == start for board in console.boards], [True, False, True, False])

    def test_as_black_keeps_black_to_move(self) -> None:
        console = Console("e5", "undo")
        game_session = session(console, "b")
        game_session.run()
        self.assertEqual(len(console.boards), 5)
        self.assertEqual(console.boards[-1], console.boards[1])
        self.assertEqual(len(game_session.san_history), 1)

    def test_with_no_moves_does_nothing(self) -> None:
        console = Console("undo")
        game_session = session(console)
        game_session.run()
        self.assertEqual(game_session.san_history, [])


class AgentOpponent(unittest.TestCase):
    def test_announces_the_agent_and_its_move(self) -> None:
        def ask(agent: DetectedAgent, game: Chess, history: Sequence[str]) -> tuple[Move | None, str]:
            self.assertEqual((agent, list(history)), (CLAUDE, []))
            return next(m for m in game.moves() if m.uci() == "e2e4"), "MOVE: e4"

        console = Console()
        session(console, "b", opponent=CLAUDE, ask_agent=ask).run()
        self.assertTrue(console.output[0].startswith("You are Black against Claude Code."))
        self.assertEqual(console.output[2:4], ["Claude Code is thinking...", "Claude Code plays e4"])

    def test_falls_back_to_the_engine_with_a_cleaned_snippet(self) -> None:
        noise = "\x1b[31mno\x1b[0m\n  idea " + "x" * 200

        console = Console()
        session(console, "b", opponent=CLAUDE, ask_agent=lambda _agent, _game, _history: (None, noise)).run()
        snippet = ("no idea " + "x" * 200)[:120]
        self.assertEqual(
            console.output[3:5],
            [
                f"claude did not answer with a legal move ({snippet}); the engine plays instead.",
                f"{ENGINE_NAME} plays Nc3",
            ],
        )


if __name__ == "__main__":
    unittest.main()
