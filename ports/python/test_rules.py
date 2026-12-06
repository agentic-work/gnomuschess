"""Rules: strict FEN, move generation, SAN, game status and perft (ports/SPEC.md)."""

from __future__ import annotations

import os
import unittest

from gnomuschess import START, Chess, FenError, Move, perft, valid_fen
from spec_fixtures import BACK_RANK_MATE, fen_cases, perft_cases

# Perft rows above this many nodes run only when GNOMUS_PERFT_MAX_NODES raises the budget (the nightly tier).
PERFT_MAX_NODES = int(os.environ.get("GNOMUS_PERFT_MAX_NODES", "10000"))


def play(game: Chess, *ucis: str) -> Chess:
    for uci in ucis:
        game.move(find_uci(game, uci))
    return game


def find_uci(game: Chess, uci: str) -> Move:
    return next(move for move in game.moves() if move.uci() == uci)


def legal_ucis(game: Chess) -> set[str]:
    return {move.uci() for move in game.moves()}


LANGUAGE_REJECTED_FENS = {
    "non-ASCII counter digit": "4k3/8/8/8/8/8/8/4K3 w - - 0 \N{ARABIC-INDIC DIGIT ONE}",
    "empty": "",
}


class StrictFen(unittest.TestCase):
    def test_accepts_the_shared_accept_cases(self) -> None:
        for case in fen_cases():
            if case.accept:
                with self.subTest(case.reason):
                    self.assertTrue(valid_fen(case.fen))

    def test_refuses_the_shared_refuse_cases_with_bad_fen(self) -> None:
        for case in fen_cases():
            if not case.accept:
                with self.subTest(case.reason):
                    self.assertFalse(valid_fen(case.fen))
                    with self.assertRaisesRegex(FenError, "^bad FEN$"):
                        Chess(case.fen)

    def test_refuses_text_only_python_strings_can_hold(self) -> None:
        for reason, fen in LANGUAGE_REJECTED_FENS.items():
            with self.subTest(reason):
                self.assertFalse(valid_fen(fen))

    def test_normalises_whitespace_and_fills_missing_counters(self) -> None:
        self.assertEqual(Chess("  4k3/8/8/8/8/8/8/4K3   w  -  - ").fen(), "4k3/8/8/8/8/8/8/4K3 w - - 0 1")

    def test_full_move_number_zero_reads_as_one(self) -> None:
        self.assertEqual(Chess("4k3/8/8/8/8/8/8/4K3 w - - 7 0").fen(), "4k3/8/8/8/8/8/8/4K3 w - - 7 1")

    def test_repeated_castling_letters_grant_the_right_once(self) -> None:
        self.assertEqual(Chess("r3k2r/8/8/8/8/8/8/R3K2R w KK - 0 1").fen().split()[2], "K")

    def test_spec_positions_round_trip(self) -> None:
        for fen in {case.fen for case in perft_cases()}:
            with self.subTest(fen=fen):
                self.assertEqual(Chess(fen).fen(), fen)


class Perft(unittest.TestCase):
    def test_spec_table_is_found(self) -> None:
        self.assertGreaterEqual(len(perft_cases()), 15)

    def test_node_counts_match_the_spec(self) -> None:
        for case in perft_cases():
            if case.nodes > PERFT_MAX_NODES:
                continue
            with self.subTest(fen=case.fen, depth=case.depth):
                game = Chess(case.fen)
                self.assertEqual(perft(game, case.depth), case.nodes)
                self.assertEqual(game.fen(), case.fen)

    def test_depth_zero_counts_the_position_itself(self) -> None:
        self.assertEqual(perft(Chess(), 0), 1)


class MoveGeneration(unittest.TestCase):
    def test_castles_both_ways_when_path_is_clear_and_safe(self) -> None:
        moves = legal_ucis(Chess("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"))
        self.assertLessEqual({"e1g1", "e1c1"}, moves)

    def test_does_not_castle(self) -> None:
        cases = {
            "through an attacked square": ("r3k2r/8/8/8/8/8/5r2/R3K2R w KQ - 0 1", "e1g1"),
            "out of check": ("4k3/8/8/4r3/8/8/8/R3K2R w KQ - 0 1", "e1g1"),
            "across a piece": ("4k3/8/8/8/8/8/8/RN2K1NR w KQ - 0 1", "e1c1"),
            "without the rook": ("4k3/8/8/8/8/8/8/4K3 w KQ - 0 1", "e1g1"),
            "without the right": ("4k3/8/8/8/8/8/8/R3K2R w Q - 0 1", "e1g1"),
            "with the king off its square": ("4k3/8/8/8/8/8/8/R2K3R w KQ - 0 1", "d1f1"),
        }
        for reason, (fen, castle) in cases.items():
            with self.subTest(reason):
                self.assertNotIn(castle, legal_ucis(Chess(fen)))

    def test_castling_moves_the_rook_and_unmake_restores_it(self) -> None:
        for castle, after in (
            ("e1g1", "r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1"),
            ("e8c8", "2kr3r/8/8/8/8/8/8/R3K2R w KQ - 1 2"),
        ):
            fen = "r3k2r/8/8/8/8/8/8/R3K2R " + ("w KQkq - 0 1" if castle[1] == "1" else "b KQkq - 0 1")
            with self.subTest(castle):
                game = Chess(fen)
                game.make(find_uci(game, castle))
                self.assertEqual(game.fen(), after)
                game.unmake()
                self.assertEqual(game.fen(), fen)

    def test_moving_or_capturing_a_rook_or_king_drops_its_rights(self) -> None:
        cases = {"a1xa8": ("a1a8", "Kk"), "king step": ("e1e2", "kq"), "h-rook step": ("h1h2", "Qkq")}
        for reason, (uci, rights) in cases.items():
            with self.subTest(reason):
                game = play(Chess("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"), uci)
                self.assertEqual(game.fen().split()[2], rights)

    def test_half_move_clock_counts_quiet_moves_and_resets_on_pawn_moves_and_captures(self) -> None:
        cases = {"quiet piece move": ("e3c4", 11), "pawn move": ("a2a3", 0), "capture": ("e3d5", 0)}
        for reason, (uci, half) in cases.items():
            with self.subTest(reason):
                game = play(Chess("4k3/8/8/3r4/8/4N3/P7/4K3 w - - 10 20"), uci)
                self.assertEqual(game.half, half)

    def test_double_push_sets_en_passant_for_one_ply(self) -> None:
        game = play(Chess(), "e2e4")
        self.assertEqual(game.fen().split()[3], "e3")
        play(game, "g8f6")
        self.assertEqual(game.fen().split()[3], "-")

    def test_en_passant_captures_the_pawn_beside_and_unmake_restores_it(self) -> None:
        fen = "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2"
        game = Chess(fen)
        capture = find_uci(game, "e5d6")
        self.assertEqual((capture.captured, capture.capture_square), ("p", 35))
        game.make(capture)
        self.assertEqual(game.fen(), "4k3/8/3P4/8/8/8/8/4K3 b - - 0 2")
        game.unmake()
        self.assertEqual(game.fen(), fen)

    def test_promotes_to_each_piece_in_spec_order(self) -> None:
        game = Chess("4k3/P7/8/8/8/8/8/4K3 w - - 0 1")
        self.assertEqual([m.uci() for m in game.moves() if m.piece == "p"], ["a7a8q", "a7a8r", "a7a8b", "a7a8n"])

    def test_capture_promotion_unmakes_to_a_pawn_and_the_victim(self) -> None:
        fen = "1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1"
        game = Chess(fen)
        game.make(find_uci(game, "a7b8n"))
        self.assertEqual(game.fen(), "1N2k3/8/8/8/8/8/8/4K3 b - - 0 1")
        game.unmake()
        self.assertEqual(game.fen(), fen)

    def test_black_pawns_move_down_the_board(self) -> None:
        game = Chess("4k3/3p4/8/8/8/8/6p1/4K2R b - - 0 1")
        self.assertEqual(
            {m.uci() for m in game.moves() if m.piece == "p"},
            {"d7d6", "d7d5", "g2g1q", "g2g1r", "g2g1b", "g2g1n", "g2h1q", "g2h1r", "g2h1b", "g2h1n"},
        )

    def test_pinned_piece_may_move_only_along_the_pin(self) -> None:
        moves = legal_ucis(Chess("4r1k1/8/8/8/8/8/4R3/4K3 w - - 0 1"))
        self.assertNotIn("e2d2", moves)
        self.assertIn("e2e5", moves)

    def test_attacks_by_each_piece(self) -> None:
        cases = {
            "white pawn attacks diagonally up": ("4k3/8/8/8/8/8/3P4/4K3 w - - 0 1", "e3", "w", True),
            "white pawn does not attack straight up": ("4k3/8/8/8/8/8/3P4/4K3 w - - 0 1", "d3", "w", False),
            "black pawn attacks diagonally down": ("4k3/8/8/8/3p4/8/8/4K3 w - - 0 1", "c3", "b", True),
            "knight": ("4k3/8/8/8/8/8/8/1N2K3 w - - 0 1", "c3", "w", True),
            "king": ("4k3/8/8/8/8/8/8/4K3 w - - 0 1", "d2", "w", True),
            "rook along a file": ("4k3/8/8/8/8/8/8/R3K3 w - - 0 1", "a7", "w", True),
            "queen along a diagonal": ("4k3/8/8/8/8/8/8/Q3K3 w - - 0 1", "g7", "w", True),
            "bishop blocked": ("4k3/8/8/8/8/2p5/8/B3K3 w - - 0 1", "d4", "w", False),
            "rook of the other side": ("4k3/8/8/8/8/8/8/R3K3 w - - 0 1", "a7", "b", False),
        }
        for reason, (fen, square, by, expected) in cases.items():
            with self.subTest(reason):
                index = (ord(square[0]) - ord("a")) + (int(square[1]) - 1) * 8
                self.assertEqual(Chess(fen).attacked(index, by), expected)


SAN_CASES = {
    "kingside castling": ("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1g1", "O-O"),
    "queenside castling": ("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1c1", "O-O-O"),
    "pawn push": (START, "e2e4", "e4"),
    "pawn capture": ("4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1", "e4d5", "exd5"),
    "en passant": ("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2", "e5d6", "exd6"),
    "promotion with check": ("4k3/P7/8/8/8/8/8/4K3 w - - 0 1", "a7a8q", "a8=Q+"),
    "under-promotion": ("4k3/P7/8/8/8/8/8/4K3 w - - 0 1", "a7a8n", "a8=N"),
    "piece move": (START, "g1f3", "Nf3"),
    "piece capture": ("4k3/8/8/3p4/8/4N3/8/4K3 w - - 0 1", "e3d5", "Nxd5"),
    "file disambiguation": ("4k3/8/8/8/8/8/8/1N2KN2 w - - 0 1", "b1d2", "Nbd2"),
    "rank disambiguation": ("4k3/8/8/8/8/R7/8/R3K3 w - - 0 1", "a1a2", "R1a2"),
    "square disambiguation": ("7k/8/8/8/8/3Q4/8/3Q1QK1 w - - 0 1", "d1e2", "Qd1e2"),
    "mate": (BACK_RANK_MATE, "a1a8", "Ra8#"),
    "stalemate is not mate": ("7k/4Q3/6K1/8/8/8/8/8 w - - 0 1", "e7f7", "Qf7"),
}


class Notation(unittest.TestCase):
    def test_san(self) -> None:
        for reason, (fen, uci, san) in SAN_CASES.items():
            with self.subTest(reason):
                game = Chess(fen)
                self.assertEqual(game.san(find_uci(game, uci)), san)
                self.assertEqual(game.fen(), Chess(fen).fen())


STATUS_CASES = {
    "fool's mate": ("rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3", "checkmate"),
    "stalemate": ("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", "stalemate"),
    "bare kings": ("8/8/4k3/8/8/4K3/8/8 w - - 0 1", "draw"),
    "lone knight": ("8/8/4k3/8/8/4K3/8/6N1 w - - 0 1", "draw"),
    "lone bishop": ("8/8/4k3/8/8/4K3/8/5b2 w - - 0 1", "draw"),
    "two bishops": ("8/8/4k3/8/8/4K3/8/2B2B2 w - - 0 1", "playing"),
    "lone rook": ("8/8/4k3/8/8/4K3/8/7R w - - 0 1", "playing"),
    "lone pawn": ("8/8/4k3/8/8/4K3/P7/8 w - - 0 1", "playing"),
    "fifty moves": ("4k3/8/8/8/8/8/8/R3K3 w - - 100 80", "draw"),
    "one ply short of fifty moves": ("4k3/8/8/8/8/8/8/R3K3 w - - 99 80", "playing"),
    "start": (START, "playing"),
}


class Status(unittest.TestCase):
    def test_status(self) -> None:
        for reason, (fen, status) in STATUS_CASES.items():
            with self.subTest(reason):
                self.assertEqual(Chess(fen).status(), status)

    def test_third_repetition_is_a_draw_and_the_second_is_not(self) -> None:
        shuffle = ("g1f3", "g8f6", "f3g1", "f6g8")
        game = play(Chess(), *shuffle)
        self.assertEqual(game.status(), "playing")
        self.assertEqual(play(game, *shuffle).status(), "draw")

    def test_in_check_defaults_to_the_side_to_move(self) -> None:
        game = Chess("4k3/8/8/8/8/8/8/4K2r w - - 0 1")
        self.assertTrue(game.in_check())
        self.assertFalse(game.in_check("b"))


class History(unittest.TestCase):
    def test_undo_with_no_moves_returns_none(self) -> None:
        self.assertIsNone(Chess().undo())

    def test_undo_restores_position_and_repetition_keys(self) -> None:
        game = play(Chess(), "e2e4", "e7e5")
        undone = game.undo()
        self.assertEqual(undone.uci() if undone else None, "e7e5")
        self.assertEqual(game.fen(), "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1")
        self.assertEqual(game.keys, [Chess().key(), game.key()])


if __name__ == "__main__":
    unittest.main()
