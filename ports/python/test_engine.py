"""Engine: evaluation, move ordering, search scores and the best-move contract of ports/SPEC.md."""

from __future__ import annotations

import math
import unittest
from typing import TYPE_CHECKING

from gnomuschess import (
    MATE,
    QUIESCENCE_PLIES,
    START,
    Chess,
    Move,
    best_move,
    best_moves,
    evaluate,
    order,
    quiesce,
    search,
)
from spec_fixtures import BACK_RANK_MATE, mirror_fen

if TYPE_CHECKING:
    from collections.abc import Sequence


class Evaluation(unittest.TestCase):
    def test_start_position_is_level(self) -> None:
        self.assertEqual(evaluate(Chess()), 0)

    def test_scores_from_the_side_to_move(self) -> None:
        white_up_a_queen = "4k3/8/8/8/8/8/8/3QK3 w - - 0 1"
        self.assertEqual(evaluate(Chess(white_up_a_queen)), -evaluate(Chess(white_up_a_queen.replace(" w ", " b "))))
        self.assertGreater(evaluate(Chess(white_up_a_queen)), 800)

    def test_mirrored_position_scores_the_same(self) -> None:
        fen = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"
        self.assertEqual(evaluate(Chess(fen)), evaluate(Chess(mirror_fen(fen))))

    def test_tables_are_read_from_whites_side(self) -> None:
        # Pawn 100 plus the e2 entry of the pawn table (-20); both kings on their home squares score 0.
        self.assertEqual(evaluate(Chess("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1")), 80)

    def test_piece_square_tables_prefer_a_centre_knight(self) -> None:
        self.assertGreater(
            evaluate(Chess("4k3/8/8/8/3N4/8/8/4K3 w - - 0 1")), evaluate(Chess("4k3/8/8/8/8/8/8/N3K3 w - - 0 1"))
        )


class Ordering(unittest.TestCase):
    def test_most_valuable_victim_first_then_least_valuable_attacker(self) -> None:
        game = Chess("4k3/8/2q5/1P3r2/3N4/8/8/4K3 w - - 0 1")
        self.assertEqual([move.uci() for move in order(game.moves())][:3], ["b5c6", "d4c6", "d4f5"])

    def test_the_victim_outweighs_the_attacker(self) -> None:
        game = Chess("4k3/8/8/2r5/1n6/P1Q5/8/4K3 w - - 0 1")
        self.assertEqual([move.uci() for move in order(game.moves())][:2], ["c3c5", "a3b4"])

    def test_promotion_outranks_a_quiet_move_and_ties_keep_generation_order(self) -> None:
        game = Chess("4k3/P7/8/8/8/8/8/4K3 w - - 0 1")
        generated = [move.uci() for move in game.moves()]
        ordered = [move.uci() for move in order(game.moves())]
        self.assertEqual(ordered[:4], ["a7a8q", "a7a8r", "a7a8b", "a7a8n"])
        self.assertEqual(ordered[4:], [uci for uci in generated if not uci.startswith("a7a8")])


class Search(unittest.TestCase):
    def test_mated_side_scores_minus_mate_plus_ply(self) -> None:
        mated = Chess("rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3")
        self.assertEqual(search(mated, 3, -math.inf, math.inf, 2), -MATE + 2)

    def test_stalemate_scores_zero(self) -> None:
        self.assertEqual(search(Chess("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"), 3, -math.inf, math.inf, 1), 0)

    def test_the_search_horizon_resolves_captures(self) -> None:
        game = Chess("4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1")
        self.assertEqual(search(game, 0, -math.inf, math.inf, 0), quiesce(game, -math.inf, math.inf, QUIESCENCE_PLIES))
        self.assertGreater(search(game, 0, -math.inf, math.inf, 0), evaluate(game))

    def test_mate_in_one_scores_mate_minus_one_ply(self) -> None:
        self.assertEqual(search(Chess(BACK_RANK_MATE), 2, -math.inf, math.inf, 0), MATE - 1)

    def test_quiescence_stands_pat_at_depth_zero(self) -> None:
        game = Chess("4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1")
        self.assertEqual(quiesce(game, -math.inf, math.inf, 0), evaluate(game))

    def test_quiescence_resolves_a_hanging_queen(self) -> None:
        game = Chess("4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1")
        self.assertGreater(quiesce(game, -math.inf, math.inf, 4), evaluate(game) + 800)

    def test_quiescence_stands_pat_when_the_static_score_reaches_beta(self) -> None:
        game = Chess("4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1")
        self.assertEqual(quiesce(game, -math.inf, evaluate(game), 4), evaluate(game))

    def test_quiescence_fails_high_on_a_capture_reaching_beta(self) -> None:
        game = Chess("4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1")
        self.assertGreaterEqual(quiesce(game, -math.inf, 100, 4), 100)


class BestMove(unittest.TestCase):
    def test_back_rank_mate_is_the_only_best_move_at_every_spec_depth(self) -> None:
        for depth in (1, 2, 3):
            with self.subTest(depth=depth):
                self.assertEqual([move.uci() for move in best_moves(Chess(BACK_RANK_MATE), depth)], ["a1a8"])

    def test_takes_a_free_queen(self) -> None:
        self.assertEqual([move.uci() for move in best_moves(Chess("4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1"), 2)], ["e4d5"])

    def test_keeps_every_exact_tie_in_generation_order(self) -> None:
        self.assertEqual([move.uci() for move in best_moves(Chess(START), 1)], ["b1c3", "g1f3"])

    def test_picks_among_the_ties_with_the_given_choice(self) -> None:
        seen: list[Sequence[Move]] = []

        def last(moves: Sequence[Move]) -> Move:
            seen.append(moves)
            return moves[-1]

        picked = best_move(Chess(START), 1, last)
        self.assertEqual([[move.uci() for move in moves] for moves in seen], [["b1c3", "g1f3"]])
        self.assertEqual(picked.uci() if picked else None, "g1f3")

    def test_no_move_when_the_game_is_over(self) -> None:
        self.assertIsNone(best_move(Chess("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"), 2))

    def test_search_leaves_the_position_untouched(self) -> None:
        game = Chess("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1")
        before = game.fen()
        best_moves(game, 2)
        self.assertEqual((game.fen(), game.history), (before, []))


if __name__ == "__main__":
    unittest.main()
