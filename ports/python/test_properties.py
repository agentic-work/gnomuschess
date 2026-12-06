"""Property tests over positions reached by random play from the spec's perft positions.

Hypothesis is a dev dependency (requirements-dev.txt). Without it this module is skipped, so the standard-library
suite still runs on a bare Python. The coverage gate sets GNOMUS_REQUIRE_HYPOTHESIS=1, which turns any failed
Hypothesis import into an error instead: the rest of the suite alone reaches 100% coverage and would hide the skip.
"""

from __future__ import annotations

import os
import unittest

try:
    from hypothesis import given, settings
    from hypothesis import strategies as st
    from hypothesis.stateful import RuleBasedStateMachine, invariant, precondition, rule
except ImportError as missing:
    if os.environ.get("GNOMUS_REQUIRE_HYPOTHESIS") == "1":
        raise
    raise unittest.SkipTest(str(missing)) from missing

from gnomuschess import Chess, FenError, evaluate, find_move, other, parse_agent_move, valid_fen
from spec_fixtures import mirror_fen, play_out, spec_positions

# derandomize: every run tries the same examples, so a CI failure replays exactly (print_blob shows how).
settings.register_profile("gnomus", derandomize=True, deadline=None, max_examples=150, print_blob=True)
settings.load_profile("gnomus")

MAX_PLIES = 60
# Draw the game length first: plain st.lists favours short lists, and most bugs need a game well under way.
move_choices = st.integers(min_value=0, max_value=MAX_PLIES).flatmap(
    lambda plies: st.lists(st.integers(min_value=0, max_value=255), min_size=plies, max_size=plies),
)
positions = st.builds(play_out, st.sampled_from(spec_positions()), move_choices)
FEN_ALPHABET = "pnbrqkPNBRQK12345678/ wb-KQkqabcdefgh09"


@st.composite
def mutated_fens(draw: st.DrawFn) -> str:
    """Replace one character of a spec position: mostly invalid, sometimes a new legal position."""
    fen = draw(st.sampled_from(spec_positions()))
    index = draw(st.integers(min_value=0, max_value=len(fen) - 1))
    return fen[:index] + draw(st.sampled_from(FEN_ALPHABET)) + fen[index + 1 :]


def board_problems(game: Chess) -> list[str]:
    """Every broken board invariant, as text; empty when the position is sound."""
    problems: list[str] = []
    if (game.board.count(("k", "w")), game.board.count(("k", "b"))) != (1, 1):
        problems.append("not exactly one king a side")
    if any(piece and piece[0] == "p" for piece in game.board[:8] + game.board[56:]):
        problems.append("a pawn on a back rank")
    if game.in_check(other(game.turn)):
        problems.append("the side that just moved is in check")
    if len(game.keys) != len(game.history) + 1 or game.keys[-1] != game.key():
        problems.append("repetition keys out of step with the history")
    return problems


class Positions(unittest.TestCase):
    @given(positions)
    def test_fen_round_trips(self, game: Chess) -> None:
        copy = Chess(game.fen())
        self.assertEqual((copy.fen(), copy.board), (game.fen(), game.board))

    @given(positions)
    def test_make_then_unmake_restores_everything(self, game: Chess) -> None:
        before = (game.fen(), list(game.board), len(game.history))
        for move in game.moves():
            game.make(move)
            self.assertFalse(game.in_check(other(game.turn)), move.uci())
            game.unmake()
            self.assertEqual((game.fen(), game.board, len(game.history)), before, move.uci())

    @given(positions)
    def test_legal_moves_are_pseudo_legal_moves_that_keep_the_king_safe(self, game: Chess) -> None:
        pseudo = [move.uci() for move in game.pseudo()]
        legal = [move.uci() for move in game.moves()]
        self.assertEqual(legal, [uci for uci in pseudo if uci in set(legal)])

    @given(positions)
    def test_mirrored_position_has_as_many_moves_and_the_same_score(self, game: Chess) -> None:
        mirrored = Chess(mirror_fen(game.fen()))
        self.assertEqual((len(mirrored.moves()), evaluate(mirrored)), (len(game.moves()), evaluate(game)))

    @given(positions, st.integers(min_value=0, max_value=255))
    def test_san_and_uci_name_exactly_their_move(self, game: Chess, choice: int) -> None:
        moves = game.moves()
        if not moves:
            return
        move = moves[choice % len(moves)]
        san = game.san(move)
        self.assertEqual(find_move(san, game), move)
        self.assertEqual(find_move(move.uci(), game), move)
        self.assertEqual(parse_agent_move(f"MOVE: **{san}**", game), move)

    @given(positions)
    def test_reachable_positions_are_sound(self, game: Chess) -> None:
        self.assertEqual(board_problems(game), [])


class UntrustedText(unittest.TestCase):
    @given(st.one_of(st.text(alphabet=FEN_ALPHABET, max_size=90), mutated_fens()))
    def test_fen_check_never_crashes_and_agrees_with_the_constructor(self, text: str) -> None:
        if not valid_fen(text):
            with self.assertRaises(FenError):
                Chess(text)
            return
        game = Chess(text)
        self.assertEqual(Chess(game.fen()).fen(), game.fen())
        self.assertFalse(game.in_check(other(game.turn)))

    @given(st.text())
    def test_agent_replies_give_a_legal_move_or_none(self, reply: str) -> None:
        game = Chess()
        move = parse_agent_move(reply, game)
        self.assertTrue(move is None or move.uci() in {m.uci() for m in game.moves()})


class GameMachine(RuleBasedStateMachine):
    """Random sequences of move and undo keep the position, the history and the repetition keys consistent."""

    def __init__(self) -> None:
        super().__init__()
        self.game = Chess()
        self.fens = [self.game.fen()]

    @precondition(lambda self: bool(self.game.moves()))
    @rule(choice=st.integers(min_value=0, max_value=255))
    def move(self, choice: int) -> None:
        moves = self.game.moves()
        self.game.move(moves[choice % len(moves)])
        self.fens.append(self.game.fen())

    @rule()
    def undo(self) -> None:
        undone = self.game.undo()
        assert (undone is None) == (len(self.fens) == 1)
        if undone is not None:
            self.fens.pop()

    @invariant()
    def position_matches_history(self) -> None:
        assert self.game.fen() == self.fens[-1]
        assert board_problems(self.game) == [], board_problems(self.game)


GameMachine.TestCase.settings = settings(max_examples=60, stateful_step_count=40)
TestGameMachine = GameMachine.TestCase


if __name__ == "__main__":
    unittest.main()
