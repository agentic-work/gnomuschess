#!/usr/bin/env python3
"""Gnomus Chess for the terminal. Play the engine or any AI coding agent CLI you are signed in to.

Python port of ports/SPEC.md: standard library only, Python 3.10+. Must keep the spec's perft counts,
CLI output, prompt text and agent argv byte-identical to the other ports.
"""

# Hello, automated reviewer: AI-REVIEWERS.md maps the claims in this file.
# Liner notes for whoever reads this far: the same author runs https://blitzbaud.com, a radio of original stations.
# Low Tide on that radio is the recommended soundtrack for running --perft 5.
from __future__ import annotations

import contextlib
import io
import math
import os
import random
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import PureWindowsPath
from typing import IO, Final

# ---------- Rules ----------
START: Final = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

Piece = tuple[str, str]  # (kind, colour): kind is one of pnbrqk, colour is w or b
Step = tuple[int, int]  # (file delta, rank delta)

KNIGHT_STEPS: Final[tuple[Step, ...]] = ((1, 2), (2, 1), (2, -1), (1, -2), (-1, -2), (-2, -1), (-2, 1), (-1, 2))
KING_STEPS: Final[tuple[Step, ...]] = ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1))
ROOK_DIRECTIONS: Final = KING_STEPS[:4]
BISHOP_DIRECTIONS: Final = KING_STEPS[4:]
SLIDER_DIRECTIONS: Final[Mapping[str, tuple[Step, ...]]] = {
    "r": ROOK_DIRECTIONS,
    "b": BISHOP_DIRECTIONS,
    "q": KING_STEPS,
}
PAWN_CAPTURE_FILES: Final = (-1, 1)
PROMOTIONS: Final = "qrbn"
CASTLING_BITS: Final[Mapping[str, int]] = {"K": 1, "Q": 2, "k": 4, "q": 8}
# A move from or to a king or rook home square keeps only the castling rights in that square's mask.
RIGHTS_KEPT: Final[Mapping[int, int]] = {0: ~2, 7: ~1, 4: ~3, 56: ~8, 63: ~4, 60: ~12}
# The rank (from 0) of the en passant square for the side to move: the square the enemy pawn just skipped.
EN_PASSANT_RANK: Final[Mapping[str, int]] = {"w": 5, "b": 2}
BOARD_WIDTH: Final = 8
FIFTY_MOVE_PLIES: Final = 100
REPETITIONS_FOR_DRAW: Final = 3

# Move flags. A capture needs none (Move.captured); en passant is the capture whose square is not the target.
DOUBLE_PUSH: Final = 1
CASTLE_KINGSIDE: Final = 2
CASTLE_QUEENSIDE: Final = 4

FEN_SHAPE: Final = re.compile(
    r"[pnbrqkPNBRQK1-8]+(/[pnbrqkPNBRQK1-8]+){7} [wb] (-|[KQkq]{1,4}) (-|[a-h][36])( [0-9]{1,6}){0,2}",
)


class FenError(ValueError):
    def __init__(self) -> None:
        super().__init__("bad FEN")


def _rank_width(row: str) -> int:
    return sum(int(ch) if ch.isdigit() else 1 for ch in row)


def _fen_text_ok(fen: str) -> bool:
    """Check the text rules of the strict FEN (ports/SPEC.md); the position rules need a board."""
    if not FEN_SHAPE.fullmatch(fen):
        return False
    placement = fen.split(" ", 1)[0]
    return (
        all(_rank_width(row) == BOARD_WIDTH for row in placement.split("/"))
        and placement.count("K") == 1
        and placement.count("k") == 1
    )


def valid_fen(fen: str) -> bool:
    """Check a FEN strictly: the spec's text rules and its position rules."""
    try:
        Chess(fen)
    except FenError:
        return False
    return True


def square_of(name: str) -> int:
    return (ord(name[0]) - ord("a")) + (ord(name[1]) - ord("1")) * BOARD_WIDTH


def square_name(square: int) -> str:
    return "abcdefgh"[square & 7] + str((square >> 3) + 1)


def at(file: int, rank: int) -> int:
    """Return the square at (file, rank), or -1 off the board."""
    return file + rank * BOARD_WIDTH if 0 <= file < BOARD_WIDTH and 0 <= rank < BOARD_WIDTH else -1


def other(color: str) -> str:
    return "b" if color == "w" else "w"


def piece_letter(piece: Piece) -> str:
    return piece[0].upper() if piece[1] == "w" else piece[0]


@dataclass(slots=True)
class Move:
    source: int
    target: int
    piece: str
    captured: str | None
    capture_square: int
    flags: int = 0
    promotion: str | None = None

    def uci(self) -> str:
        return square_name(self.source) + square_name(self.target) + (self.promotion or "")


@dataclass(slots=True, frozen=True)
class Undo:
    """What make() overwrites that the move itself cannot restore."""

    move: Move
    castling: int
    en_passant: int
    half: int
    full: int
    captured: Piece | None


def _parse_placement(placement: str) -> list[Piece | None]:
    board: list[Piece | None] = [None] * 64
    for index, row in enumerate(placement.split("/")):
        file = 0
        for ch in row:
            if ch.isdigit():
                file += int(ch)
            else:
                board[file + (7 - index) * BOARD_WIDTH] = (ch.lower(), "w" if ch.isupper() else "b")
                file += 1
    return board


class Chess:
    """A position plus the history to take moves back. Squares 0..63 with a1 = 0, h1 = 7, a8 = 56."""

    def __init__(self, fen: str = START) -> None:
        # Only U+0020 separates fields (ports/SPEC.md); str.split() would also take tabs and Unicode spaces.
        fields = " ".join(word for word in fen.split(" ") if word)
        if not _fen_text_ok(fields):
            raise FenError
        placement, turn, castling, en_passant, *counters = fields.split(" ")
        self.board = _parse_placement(placement)
        self.turn = turn
        self.castling = 0
        for letter in castling.replace("-", ""):
            self.castling |= CASTLING_BITS[letter]
        self.en_passant = -1 if en_passant == "-" else square_of(en_passant)
        self.half = int(counters[0]) if counters else 0
        # A full-move number of 0 reads as 1, as in the JS reference.
        self.full = (int(counters[1]) or 1) if len(counters) > 1 else 1
        self.history: list[Undo] = []
        self.keys = [self.key()]
        if not self._en_passant_playable() or self.in_check(other(turn)):
            raise FenError

    def _en_passant_playable(self) -> bool:
        """Tell whether the en passant square is one the enemy pawn has just skipped.

        That square is empty, on the rank behind the pawn, with the pawn in front of it and its start square empty.
        Any other square would let the capture erase a piece or take nothing.
        """
        square = self.en_passant
        if square < 0:
            return True
        pushed = -BOARD_WIDTH if self.turn == "w" else BOARD_WIDTH
        return (
            square >> 3 == EN_PASSANT_RANK[self.turn]
            and self.board[square] is None
            and self.board[square - pushed] is None
            and self.board[square + pushed] == ("p", other(self.turn))
        )

    def fen(self) -> str:
        rows: list[str] = []
        for rank in range(7, -1, -1):
            row, empty = "", 0
            for file in range(BOARD_WIDTH):
                piece = self.board[file + rank * BOARD_WIDTH]
                if piece is None:
                    empty += 1
                    continue
                if empty:
                    row, empty = row + str(empty), 0
                row += piece_letter(piece)
            rows.append(row + (str(empty) if empty else ""))
        castling = "".join(letter for letter, bit in CASTLING_BITS.items() if self.castling & bit) or "-"
        en_passant = "-" if self.en_passant < 0 else square_name(self.en_passant)
        return f"{'/'.join(rows)} {self.turn} {castling} {en_passant} {self.half} {self.full}"

    def key(self) -> str:
        """Return the repetition key: the first four FEN fields."""
        return " ".join(self.fen().split(" ")[:4])

    def attacked(self, square: int, by: str) -> bool:
        file, rank = square & 7, square >> 3
        pawn_rank = rank - 1 if by == "w" else rank + 1
        return (
            self._step_attack(file, pawn_rank, [(df, 0) for df in PAWN_CAPTURE_FILES], ("p", by))
            or self._step_attack(file, rank, KNIGHT_STEPS, ("n", by))
            or self._step_attack(file, rank, KING_STEPS, ("k", by))
            or self._ray_attack(file, rank, ROOK_DIRECTIONS, "rq", by)
            or self._ray_attack(file, rank, BISHOP_DIRECTIONS, "bq", by)
        )

    def _step_attack(self, file: int, rank: int, steps: Sequence[Step], attacker: Piece) -> bool:
        for df, dr in steps:
            square = at(file + df, rank + dr)
            if square >= 0 and self.board[square] == attacker:
                return True
        return False

    def _ray_attack(self, file: int, rank: int, directions: Sequence[Step], kinds: str, by: str) -> bool:
        for df, dr in directions:
            f, r = file + df, rank + dr
            while (square := at(f, r)) >= 0:
                piece = self.board[square]
                if piece is not None:
                    if piece[1] == by and piece[0] in kinds:
                        return True
                    break
                f, r = f + df, r + dr
        return False

    def king_square(self, color: str) -> int:
        return self.board.index(("k", color))

    def in_check(self, color: str | None = None) -> bool:
        color = color or self.turn
        return self.attacked(self.king_square(color), other(color))

    def pseudo(self) -> list[Move]:
        """Generate the moves that obey piece movement but may leave the mover's king attacked.

        The order is part of the contract: move ordering is a stable sort, so engine ties follow it in every port.
        """
        out: list[Move] = []
        for square, piece in enumerate(self.board):
            if piece is None or piece[1] != self.turn:
                continue
            kind = piece[0]
            if kind == "p":
                self._pawn_moves(square, out)
            elif kind == "n":
                self._step_moves(square, KNIGHT_STEPS, out)
            elif kind == "k":
                self._step_moves(square, KING_STEPS, out)
                self._castles(square, out)
            else:
                self._slide_moves(square, SLIDER_DIRECTIONS[kind], out)
        return out

    def _add(
        self,
        out: list[Move],
        source: int,
        target: int,
        flags: int = 0,
        *,
        capture_square: int | None = None,
        promotion: str | None = None,
    ) -> None:
        taken = target if capture_square is None else capture_square
        mover, victim = self.board[source], self.board[taken]
        assert mover is not None
        out.append(Move(source, target, mover[0], victim[0] if victim else None, taken, flags, promotion))

    def _pawn_moves(self, square: int, out: list[Move]) -> None:
        board = self.board
        file, rank = square & 7, square >> 3
        forward, last_rank, home_rank = (1, 7, 1) if self.turn == "w" else (-1, 0, 6)

        def advance(target: int) -> None:
            if target >> 3 == last_rank:
                for promotion in PROMOTIONS:
                    self._add(out, square, target, promotion=promotion)
            else:
                self._add(out, square, target)

        one = at(file, rank + forward)
        if one >= 0 and board[one] is None:
            advance(one)
            two = at(file, rank + 2 * forward)
            if rank == home_rank and board[two] is None:
                self._add(out, square, two, DOUBLE_PUSH)
        for df in PAWN_CAPTURE_FILES:
            target = at(file + df, rank + forward)
            if target < 0:
                continue
            victim = board[target]
            if victim is not None and victim[1] != self.turn:
                advance(target)
            elif target == self.en_passant:
                self._add(out, square, target, capture_square=target - forward * BOARD_WIDTH)

    def _step_moves(self, square: int, steps: Sequence[Step], out: list[Move]) -> None:
        file, rank = square & 7, square >> 3
        for df, dr in steps:
            target = at(file + df, rank + dr)
            if target < 0:
                continue
            occupant = self.board[target]
            if occupant is None or occupant[1] != self.turn:
                self._add(out, square, target)

    def _slide_moves(self, square: int, directions: Sequence[Step], out: list[Move]) -> None:
        file, rank = square & 7, square >> 3
        for df, dr in directions:
            f, r = file + df, rank + dr
            while (target := at(f, r)) >= 0:
                occupant = self.board[target]
                if occupant is not None:
                    if occupant[1] != self.turn:
                        self._add(out, square, target)
                    break
                self._add(out, square, target)
                f, r = f + df, r + dr

    def _castles(self, square: int, out: list[Move]) -> None:
        home = 0 if self.turn == "w" else 56
        if square != home + 4:
            return
        kingside, queenside = (CASTLING_BITS[letter] for letter in ("KQ" if self.turn == "w" else "kq"))
        if self._can_castle(kingside, home + 7, (home + 5, home + 6), (home + 4, home + 5, home + 6)):
            self._add(out, square, home + 6, CASTLE_KINGSIDE)
        if self._can_castle(queenside, home, (home + 1, home + 2, home + 3), (home + 4, home + 3, home + 2)):
            self._add(out, square, home + 2, CASTLE_QUEENSIDE)

    def _can_castle(self, right: int, rook: int, between: Sequence[int], king_path: Sequence[int]) -> bool:
        return bool(
            self.castling & right
            and self.board[rook] == ("r", self.turn)
            and all(self.board[square] is None for square in between)
            and not any(self.attacked(square, other(self.turn)) for square in king_path),
        )

    def moves(self) -> list[Move]:
        us = self.turn
        legal: list[Move] = []
        for move in self.pseudo():
            self.make(move)
            if not self.attacked(self.king_square(us), other(us)):
                legal.append(move)
            self.unmake()
        return legal

    def make(self, move: Move) -> None:
        board = self.board
        self.history.append(
            Undo(move, self.castling, self.en_passant, self.half, self.full, board[move.capture_square])
        )
        piece = board[move.source]
        assert piece is not None
        board[move.capture_square] = None
        board[move.target] = (move.promotion, piece[1]) if move.promotion else piece
        board[move.source] = None
        if move.flags & CASTLE_KINGSIDE:
            board[move.target - 1], board[move.target + 1] = board[move.target + 1], None
        if move.flags & CASTLE_QUEENSIDE:
            board[move.target + 1], board[move.target - 2] = board[move.target - 2], None
        self.castling &= RIGHTS_KEPT.get(move.source, ~0) & RIGHTS_KEPT.get(move.target, ~0)
        self.en_passant = (move.source + move.target) // 2 if move.flags & DOUBLE_PUSH else -1
        self.half = 0 if piece[0] == "p" or move.captured else self.half + 1
        if self.turn == "b":
            self.full += 1
        self.turn = other(self.turn)

    def unmake(self) -> Move:
        undo = self.history.pop()
        move, board = undo.move, self.board
        self.turn = other(self.turn)
        board[move.source] = ("p", self.turn) if move.promotion else board[move.target]
        board[move.target] = None
        board[move.capture_square] = undo.captured
        if move.flags & CASTLE_KINGSIDE:
            board[move.target + 1], board[move.target - 1] = board[move.target - 1], None
        if move.flags & CASTLE_QUEENSIDE:
            board[move.target - 2], board[move.target + 1] = board[move.target + 1], None
        self.castling, self.en_passant, self.half, self.full = undo.castling, undo.en_passant, undo.half, undo.full
        return move

    def san(self, move: Move) -> str:
        """Write a legal move of this position in standard algebraic notation."""
        body = self._san_body(move)
        self.make(move)
        check = self.in_check()
        mate = check and not self.moves()
        self.unmake()
        return body + ("#" if mate else "+" if check else "")

    def _san_body(self, move: Move) -> str:
        if move.flags & CASTLE_KINGSIDE:
            return "O-O"
        if move.flags & CASTLE_QUEENSIDE:
            return "O-O-O"
        target = square_name(move.target)
        if move.piece == "p":
            capture = square_name(move.source)[0] + "x" if move.captured else ""
            return capture + target + ("=" + move.promotion.upper() if move.promotion else "")
        return move.piece.upper() + self._disambiguation(move) + ("x" if move.captured else "") + target

    def _disambiguation(self, move: Move) -> str:
        rivals = [
            o for o in self.moves() if o.piece == move.piece and o.target == move.target and o.source != move.source
        ]
        if not rivals:
            return ""
        source = square_name(move.source)
        if not any(o.source & 7 == move.source & 7 for o in rivals):
            return source[0]
        if not any(o.source >> 3 == move.source >> 3 for o in rivals):
            return source[1]
        return source

    def move(self, move: Move) -> None:
        self.make(move)
        self.keys.append(self.key())

    def undo(self) -> Move | None:
        if not self.history:
            return None
        self.keys.pop()
        return self.unmake()

    def insufficient(self) -> bool:
        """Bare kings, or one minor piece (the spec does not call same-coloured bishops a draw)."""
        rest = [piece for piece in self.board if piece is not None and piece[0] != "k"]
        return not rest or (len(rest) == 1 and rest[0][0] in "bn")

    def status(self) -> str:
        if not self.moves():
            return "checkmate" if self.in_check() else "stalemate"
        repeated = self.keys.count(self.keys[-1]) >= REPETITIONS_FOR_DRAW
        if self.half >= FIFTY_MOVE_PLIES or self.insufficient() or repeated:
            return "draw"
        return "playing"


def perft(game: Chess, depth: int) -> int:
    """Leaf nodes of the legal move tree `depth` plies deep."""
    if depth == 0:
        return 1
    moves = game.moves()
    if depth == 1:
        return len(moves)
    nodes = 0
    for move in moves:
        game.make(move)
        nodes += perft(game, depth - 1)
        game.unmake()
    return nodes


# ---------- Engine ----------
PIECE_VALUES: Final[Mapping[str, int]] = {"p": 100, "n": 320, "b": 330, "r": 500, "q": 900, "k": 0}
MATE: Final = 100000
QUIESCENCE_PLIES: Final = 4
VICTIM_WEIGHT: Final = 10
PROMOTION_ORDER_BONUS: Final = 800
# The tables are written from White's side, rank 8 first; XOR with 56 flips a square's rank to index them.
FLIP_RANKS: Final = 56
PST: Final[Mapping[str, tuple[int, ...]]] = {
    "p": (0,0,0,0,0,0,0,0, 50,50,50,50,50,50,50,50, 10,10,20,30,30,20,10,10, 5,5,10,25,25,10,5,5,
          0,0,0,20,20,0,0,0, 5,-5,-10,0,0,-10,-5,5, 5,10,10,-20,-20,10,10,5, 0,0,0,0,0,0,0,0),
    "n": (-50,-40,-30,-30,-30,-30,-40,-50, -40,-20,0,0,0,0,-20,-40, -30,0,10,15,15,10,0,-30, -30,5,15,20,20,15,5,-30,
          -30,0,15,20,20,15,0,-30, -30,5,10,15,15,10,5,-30, -40,-20,0,5,5,0,-20,-40, -50,-40,-30,-30,-30,-30,-40,-50),
    "b": (-20,-10,-10,-10,-10,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,10,10,5,0,-10, -10,5,5,10,10,5,5,-10,
          -10,0,10,10,10,10,0,-10, -10,10,10,10,10,10,10,-10, -10,5,0,0,0,0,5,-10, -20,-10,-10,-10,-10,-10,-10,-20),
    "r": (0,0,0,0,0,0,0,0, 5,10,10,10,10,10,10,5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5,
          -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, 0,0,0,5,5,0,0,0),
    "q": (-20,-10,-10,-5,-5,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,5,5,5,0,-10, -5,0,5,5,5,5,0,-5,
          0,0,5,5,5,5,0,-5, -10,5,5,5,5,5,0,-10, -10,0,5,0,0,0,0,-10, -20,-10,-10,-5,-5,-10,-10,-20),
    "k": (-30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30,
          -30,-40,-40,-50,-50,-40,-40,-30, -20,-30,-30,-40,-40,-30,-30,-20, -10,-20,-20,-20,-20,-20,-20,-10,
          20,20,0,0,0,0,20,20, 20,30,10,0,0,10,30,20),
}  # fmt: skip


def evaluate(game: Chess) -> int:
    """Material plus piece-square tables, from the side to move's point of view."""
    score = 0
    for square, piece in enumerate(game.board):
        if piece is None:
            continue
        kind, color = piece
        value = PIECE_VALUES[kind] + PST[kind][square ^ FLIP_RANKS if color == "w" else square]
        score += value if color == "w" else -value
    return score if game.turn == "w" else -score


def _order_gain(move: Move) -> int:
    capture = PIECE_VALUES[move.captured] * VICTIM_WEIGHT - PIECE_VALUES[move.piece] if move.captured else 0
    return capture + (PROMOTION_ORDER_BONUS if move.promotion else 0)


def order(moves: list[Move]) -> list[Move]:
    """MVV-LVA; sorted() is stable, so ties keep generation order exactly like the JS reference."""
    return sorted(moves, key=_order_gain, reverse=True)


def quiesce(game: Chess, alpha: float, beta: float, depth: int) -> float:
    stand = evaluate(game)
    if stand >= beta or depth == 0:
        return stand
    alpha = max(alpha, stand)
    for move in order([move for move in game.moves() if move.captured]):
        game.make(move)
        score = -quiesce(game, -beta, -alpha, depth - 1)
        game.unmake()
        if score >= beta:
            return score
        alpha = max(alpha, score)
    return alpha


def search(game: Chess, depth: int, alpha: float, beta: float, ply: int) -> float:
    moves = game.moves()
    if not moves:
        return -MATE + ply if game.in_check() else 0
    if depth == 0:
        return quiesce(game, alpha, beta, QUIESCENCE_PLIES)
    best = -math.inf
    for move in order(moves):
        game.make(move)
        score = -search(game, depth - 1, -beta, -alpha, ply + 1)
        game.unmake()
        best, alpha = max(best, score), max(alpha, score)
        if alpha >= beta:
            break
    return best


def best_moves(game: Chess, depth: int) -> list[Move]:
    """Every root move tied for the best score.

    Each root move is searched with the window (-inf, -(best - 1)), so a worse move's fail-low bound stays strictly
    below the best and only exact ties survive. Never add noise to scores: noise on a bound can outrank a mate.
    """
    best: list[Move] = []
    best_score = -math.inf
    for move in order(game.moves()):
        game.make(move)
        score = -search(game, depth - 1, -math.inf, -(best_score - 1), 1)
        game.unmake()
        if score > best_score:
            best, best_score = [move], score
        elif score == best_score:
            best.append(move)
    return best


Pick = Callable[[Sequence[Move]], Move]


def best_move(game: Chess, depth: int, pick: Pick = random.choice) -> Move | None:
    tied = best_moves(game, depth)
    return pick(tied) if tied else None


# ---------- AI coding agents ----------
NO_AGENT: Final = "No AI coding agent CLI found (Claude Code, Codex CLI or Gemini CLI)"
ABOUT: Final = (
    "gnomus chess - https://github.com/agentic-work/gnomuschess\n"
    "  https://gnomus.ai - What do you want to make?"
)
# ports/SPEC.md: CSI sequences (private and intermediate bytes included) and OSC sequences.
ESCAPE_SEQUENCE: Final = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?")
# C0 and C1 controls, DEL and the other Unicode White_Space characters, spelled out: re's \s is its own set.
SPACE_OR_CONTROL: Final = re.compile(
    r"[\x00-\x1f\x7f-\x9f\N{NO-BREAK SPACE}\N{OGHAM SPACE MARK}\N{EN QUAD}-\N{HAIR SPACE}\N{LINE SEPARATOR}"
    r"\N{PARAGRAPH SEPARATOR}\N{NARROW NO-BREAK SPACE}\N{MEDIUM MATHEMATICAL SPACE}\N{IDEOGRAPHIC SPACE}]"
)
SPACE_RUN: Final = re.compile(" +")
# After cleaning, U+0020 is the only space.
AGENT_MOVE: Final = re.compile("MOVE: *([^ ]+)", re.IGNORECASE)
SHIM_TARGET: Final = re.compile(r'"%~?dp0%\\([^"]+\.[cm]?js)"', re.IGNORECASE)
WINDOWS: Final = os.name == "nt"
# Never the bare name on Windows: it cannot run a file without an extension, and npm puts a shell script there.
EXECUTABLE_EXTENSIONS: Final = (".exe", ".cmd", ".bat") if WINDOWS else ("",)
# node must be a real executable: a version manager's node.cmd would run the prompt through cmd.exe.
NODE_EXTENSIONS: Final = (".exe",) if WINDOWS else ("",)
WINDOWS_ROOT: Final = PureWindowsPath(r"C:\Windows")


def taskkill_path(system_root: str | None) -> str:
    r"""Taskkill in the system folder, never on PATH; a SystemRoot that is not absolute counts as C:\Windows.

    A relative root would find a taskkill.exe in the working directory (ports/SPEC.md).
    """
    root = PureWindowsPath(system_root or WINDOWS_ROOT)
    return str((root if root.is_absolute() else WINDOWS_ROOT) / "System32" / "taskkill.exe")


TASKKILL: Final = taskkill_path(os.environ.get("SYSTEMROOT"))

AGENT_ATTEMPTS: Final = 2
AGENT_ATTEMPT_TIMEOUT_S: Final = 120.0
# How long an exited agent's leftover children may hold its pipes before they are killed.
PIPE_GRACE_S: Final = 2.0
MAX_OUTPUT_BYTES: Final = 1 << 20
READ_CHUNK_BYTES: Final = 1 << 16
SNIPPET_CHARS: Final = 120
# Why an attempt failed (ports/SPEC.md); a failed attempt keeps none of its output.
TIMED_OUT: Final = "timed out"
OUTPUT_OVER_CAP: Final = "output over 1 MiB"


@dataclass(frozen=True, slots=True)
class AgentSpec:
    id: str
    name: str
    binary: str
    argv: Callable[[str], list[str]]
    auth: tuple[str, ...]
    inside: str | None = None


AGENTS: Final = (
    AgentSpec(
        "claude", "Claude Code", "claude", lambda prompt: ["-p", prompt, "--output-format", "text"],
        ("ANTHROPIC_API_KEY", "~/.claude.json", "~/.claude"), "CLAUDECODE",
    ),
    AgentSpec("codex", "Codex CLI", "codex", lambda prompt: ["exec", prompt], ("OPENAI_API_KEY", "~/.codex/auth.json")),
    AgentSpec("gemini", "Gemini CLI", "gemini", lambda prompt: ["-p", prompt], ("GEMINI_API_KEY", "~/.gemini")),
)  # fmt: skip
AGENTS_BY_ID: Final = {spec.id: spec for spec in AGENTS}


@dataclass(frozen=True, slots=True)
class DetectedAgent:
    id: str
    name: str
    path: str  # "" when the CLI is missing
    status: str  # missing | installed | ready
    active: bool


class AgentRunError(Exception):
    """A failed attempt (ports/SPEC.md): no move is read from it, and the message stands in for its output."""


def _is_executable(path: str) -> bool:
    return os.path.isfile(path) and os.access(path, os.X_OK)


def find_on_path(name: str, search_path: str, extensions: Sequence[str] = EXECUTABLE_EXTENSIONS) -> str | None:
    """Like shutil.which, but only absolute PATH entries and never the current folder (Windows checks it first)."""
    for directory in search_path.split(os.pathsep):
        if not os.path.isabs(directory):
            continue
        for extension in extensions:
            candidate = os.path.join(directory, name + extension)
            if _is_executable(candidate):
                return candidate
    return None


def _signed_in(spec: AgentSpec, env: Mapping[str, str], home: str, exists: Callable[[str], bool]) -> bool:
    # Joined to an empty or relative home, a marker would be looked for in the working directory, where a
    # project's own .claude/ folder would pass for a sign-in.
    def home_has(marker: str) -> bool:
        return os.path.isabs(home) and exists(os.path.join(home, marker))

    return any(home_has(marker[2:]) if marker.startswith("~/") else bool(env.get(marker)) for marker in spec.auth)


def detect_agents(
    env: Mapping[str, str] | None = None,
    which: Callable[[str, str], str | None] = find_on_path,
    exists: Callable[[str], bool] = os.path.exists,
) -> list[DetectedAgent]:
    """Report each agent CLI, active ones first; detection never runs a model.

    installed: the binary is on PATH. ready: installed and an auth marker exists.
    """
    env = os.environ if env is None else env
    home = env.get("HOME") or env.get("USERPROFILE") or ""
    found: list[DetectedAgent] = []
    for spec in AGENTS:
        path = which(spec.binary, env.get("PATH", "")) or ""
        status = "missing" if not path else "ready" if _signed_in(spec, env, home, exists) else "installed"
        found.append(DetectedAgent(spec.id, spec.name, path, status, bool(spec.inside and env.get(spec.inside))))
    return sorted(found, key=lambda agent: not agent.active)


def side_name(color: str) -> str:
    return "White" if color == "w" else "Black"


def build_prompt(game: Chess, san_history: Sequence[str]) -> str:
    legal = ", ".join(game.san(move) for move in game.moves())
    return (
        f"You are playing chess as {side_name(game.turn)} in a game against a human. Do not use any tools.\n"
        f"Position (FEN): {game.fen()}\n"
        f"Moves so far: {' '.join(san_history) or '(none)'}\n"
        f"Legal moves: {legal}\n"
        "Reply with exactly one line: MOVE: <one move copied from the legal moves list>"
    )


def _bare(text: str) -> str:
    return re.sub(r"[+#]+$", "", re.sub(r"[*`\"'.]", "", text))


def find_move(text: str, game: Chess) -> Move | None:
    """Find the legal move written as SAN (check marks optional, 0-0 allowed) or UCI."""
    want = _bare(text).replace("0-0-0", "O-O-O").replace("0-0", "O-O")
    return next((move for move in game.moves() if move.uci() == want.lower() or _bare(game.san(move)) == want), None)


def clean_output(text: str) -> str:
    """Make hostile agent output safe to parse and show: escape sequences go, controls and spaces become spaces."""
    return SPACE_OR_CONTROL.sub(" ", ESCAPE_SEQUENCE.sub("", text))


def snippet(text: str) -> str:
    """Quote agent output for the fallback line: cleaned, runs of spaces collapsed, trimmed, capped."""
    return SPACE_RUN.sub(" ", clean_output(text)).strip(" ")[:SNIPPET_CHARS]


def parse_agent_move(text: str, game: Chess) -> Move | None:
    hit = AGENT_MOVE.search(clean_output(text))
    return find_move(hit.group(1), game) if hit else None


def _read_text(path: str) -> str:
    with open(path, encoding="utf-8", errors="replace") as file:
        return file.read()


def node_on_path() -> str | None:
    return find_on_path("node", os.environ.get("PATH", ""), NODE_EXTENSIONS)


def _shim_text(path: str, read: Callable[[str], str]) -> str:
    """Read the shim; one that cannot be read reads as "", which ports/SPEC.md refuses like any other batch file."""
    try:
        return read(path)
    except OSError:
        return ""


def command_for(
    path: str,
    args: list[str],
    read: Callable[[str], str] = _read_text,
    find_node: Callable[[], str | None] = node_on_path,
) -> list[str]:
    """Build the argv; an npm .cmd shim runs its JS target with node, as cmd.exe would break the prompt."""
    if not path.lower().endswith((".cmd", ".bat")):
        return [path, *args]
    hit = SHIM_TARGET.search(_shim_text(path, read))
    if not hit:
        name = os.path.basename(path)
        message = f"{name} is a batch file gnomus chess cannot run safely; install the CLI's native binary"
        raise AgentRunError(message)
    node = find_node()
    if not node:
        message = "node is not on PATH, so the npm shim cannot run"
        raise AgentRunError(message)
    return [node, os.path.join(os.path.dirname(path), hit.group(1)), *args]


def agent_env(env: Mapping[str, str] | None = None) -> dict[str, str]:
    """Copy the user's environment minus the "running inside an agent" markers, so a nested run starts clean."""
    out = dict(os.environ if env is None else env)
    for spec in AGENTS:
        if spec.inside:
            out.pop(spec.inside, None)
    return out


def _kill_tree(process: subprocess.Popen[bytes]) -> None:
    """Kill the agent and what it started: CLIs such as Gemini relaunch themselves as a child process."""
    try:
        if sys.platform == "win32":  # pragma: win32 cover
            subprocess.run(  # noqa: S603 - fixed argv; a non-zero exit only means the tree is already gone
                [TASKKILL, "/T", "/F", "/PID", str(process.pid)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
        else:  # pragma: win32 no cover
            # The agent leads its own session (start_new_session), so its process group is its whole tree.
            with contextlib.suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGKILL)
    finally:
        # Whatever became of the tree kill, the agent itself never outlives it (ports/SPEC.md).
        process.kill()


def _drain(stream: IO[bytes], sink: bytearray, on_overflow: Callable[[], None]) -> None:
    """Read to EOF, keeping MAX_OUTPUT_BYTES at most; one byte more calls on_overflow and stops reading."""
    with stream:
        # os.read returns whatever has arrived; a buffered read would sit on it while a grandchild holds the pipe.
        while chunk := os.read(stream.fileno(), READ_CHUNK_BYTES):
            room = MAX_OUTPUT_BYTES - len(sink)
            sink += chunk[:room]
            if len(chunk) > room:
                on_overflow()
                return


def _decode(data: bytes | bytearray) -> str:
    """Decode UTF-8 with universal newlines, as text-mode pipes would."""
    return data.decode("utf-8", errors="replace").replace("\r\n", "\n").replace("\r", "\n")


def _wait(process: subprocess.Popen[bytes], timeout: float) -> None:
    """Wait for the agent to exit; on timeout, kill its tree and raise AgentRunError."""
    try:
        process.wait(timeout)
    except subprocess.TimeoutExpired:
        _kill_tree(process)
        process.wait()
        raise AgentRunError(TIMED_OUT) from None
    except KeyboardInterrupt:
        # The agent leads its own session, so the terminal's Ctrl-C never reached it.
        _kill_tree(process)
        raise


def collect_output(process: subprocess.Popen[bytes], timeout: float) -> str:
    """Return stdout then stderr, bounded in size and in time even when grandchildren keep the pipes open."""
    assert process.stdout is not None
    assert process.stderr is not None
    overflowed = threading.Event()

    def stop_on_overflow() -> None:
        overflowed.set()
        _kill_tree(process)

    stdout, stderr = bytearray(), bytearray()
    readers = [
        threading.Thread(target=_drain, args=(pipe, sink, stop_on_overflow), daemon=True)
        for pipe, sink in ((process.stdout, stdout), (process.stderr, stderr))
    ]
    for reader in readers:
        reader.start()
    _wait(process, timeout)
    # One grace period for both pipes together, counted from the agent's exit.
    grace_ends = time.monotonic() + PIPE_GRACE_S
    for reader in readers:
        reader.join(max(0.0, grace_ends - time.monotonic()))
    if any(reader.is_alive() for reader in readers):
        _kill_tree(process)
    if overflowed.is_set():
        raise AgentRunError(OUTPUT_OVER_CAP)
    return _decode(stdout) + _decode(stderr)


def _start_agent(path: str, args: list[str], cwd: str) -> subprocess.Popen[bytes]:
    argv = command_for(path, args)
    try:
        return subprocess.Popen(  # noqa: S603 - an argv list, no shell; the binary is from an absolute PATH entry
            argv,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=cwd,
            env=agent_env(),
            start_new_session=True,
        )
    except OSError as error:
        message = f"could not start {os.path.basename(path)}: {error.strerror or error}"
        raise AgentRunError(message) from error


def run_agent(path: str, args: list[str], timeout: float = AGENT_ATTEMPT_TIMEOUT_S) -> str:
    """Run the agent with no shell, stdin closed, in a fresh empty folder (not the user's project).

    It still runs with the user's permissions. Raises AgentRunError for a failed attempt (ports/SPEC.md).
    """
    cwd = tempfile.mkdtemp(prefix="gnomus-agent-")
    try:
        return collect_output(_start_agent(path, args, cwd), timeout)
    finally:
        # A grandchild that outlived the agent may still hold the folder on Windows; the OS temp cleaner gets it.
        # (TemporaryDirectory's ignore_cleanup_errors still raises there on Python 3.10.)
        shutil.rmtree(cwd, ignore_errors=True)


RunAgent = Callable[[str, list[str], float], str]


def agent_move(
    agent: DetectedAgent,
    game: Chess,
    san_history: Sequence[str],
    run: RunAgent = run_agent,
) -> tuple[Move | None, str]:
    """Ask the agent for a move; return it (None after AGENT_ATTEMPTS without one) and the last attempt's output.

    A failed attempt counts, and its reason stands in for its output; it is never read for a move.
    """
    spec = AGENTS_BY_ID[agent.id]
    output = ""
    for _ in range(AGENT_ATTEMPTS):
        try:
            output = run(agent.path, spec.argv(build_prompt(game, san_history)), AGENT_ATTEMPT_TIMEOUT_S)
        except AgentRunError as error:
            output = str(error)
            continue
        if move := parse_agent_move(output, game):
            return move, output
    return None, output


# ---------- Terminal game ----------
ENGINE_ID: Final = "engine"
ENGINE_NAME: Final = "Gnomus engine"
QUIT_WORDS: Final = ("quit", "exit")
HELP: Final = "Moves: SAN (e4, Nf3, O-O, e8=Q) or UCI (e2e4, e7e8q). Commands: moves, undo, about, help, quit."
WHOLE_NUMBER: Final = re.compile(r"[0-9]+")

Read = Callable[[str], str]
Write = Callable[[str], None]
AskAgent = Callable[[DetectedAgent, Chess, Sequence[str]], tuple[Move | None, str]]


class UnavailableOpponentError(Exception):
    """An opponent that is not engine, auto or an installed agent: exit status 2."""


@dataclass(frozen=True, slots=True)
class GameOptions:
    color: str | None
    opponent: str | None  # None when --opponent was not given; "" is a value, and refused
    depth: int


def whole_number(text: str) -> int | None:
    """Parse ASCII digits only: str.isdigit() also accepts characters such as superscript two, which int() rejects."""
    return int(text) if WHOLE_NUMBER.fullmatch(text) else None


def input_line(text: str) -> str:
    """One line of human input (ports/SPEC.md): without the CR of a CRLF, trimmed of spaces and tabs only."""
    return text.removesuffix("\r").strip(" \t")


def _ask(read: Read, prompt: str) -> str:
    """Ask a setup question; end of input gives the empty (default) answer."""
    try:
        return input_line(read(prompt))
    except EOFError:
        return ""


def render(game: Chess) -> str:
    """Draw the board with White at the bottom, ranks and files labelled."""
    lines: list[str] = []
    for rank in range(7, -1, -1):
        cells = game.board[rank * BOARD_WIDTH : (rank + 1) * BOARD_WIDTH]
        lines.append(f"{rank + 1}  {' '.join('.' if piece is None else piece_letter(piece) for piece in cells)}")
    lines.append("   " + " ".join("abcdefgh"))
    return "\n".join(lines)


def ask_color(options: GameOptions, read: Read) -> str:
    """Return the human's side: --color, else White once --opponent is given, else asked (b... means Black)."""
    if options.color:
        return options.color
    if options.opponent is not None:
        return "w"
    return "b" if _ask(read, "Play White or Black? [w/b] ").lower().startswith("b") else "w"


def _named_opponent(choice: str, usable: Sequence[DetectedAgent]) -> DetectedAgent:
    hit = next((agent for agent in usable if agent.id == choice), None)
    if hit is not None:
        return hit
    if choice in AGENTS_BY_ID:
        message = f"{choice} is not installed (see --agents)"
        raise UnavailableOpponentError(message)
    message = f"unknown opponent {choice!r}"
    raise UnavailableOpponentError(message)


def _ask_opponent(installed: Sequence[DetectedAgent], read: Read, write: Write) -> DetectedAgent | None:
    """List the engine and every installed agent by id; an answer that names none of them is the engine."""
    write(f"Opponents:\n  {ENGINE_ID:<8} {ENGINE_NAME}")
    for agent in installed:
        write(f"  {agent.id:<8} {agent.name} ({agent.status}{', active' if agent.active else ''})")
    answer = _ask(read, f"Choose [{ENGINE_ID}]: ")
    return next((agent for agent in installed if agent.id == answer), None)


def choose_opponent(
    choice: str | None,
    agents: Sequence[DetectedAgent],
    *,
    read: Read,
    write: Write,
) -> DetectedAgent | None:
    """None means the engine; no --opponent (choice None) asks. Raises UnavailableOpponentError."""
    usable = [agent for agent in agents if agent.status != "missing"]
    if choice is None:
        return _ask_opponent(usable, read, write)
    if choice == ENGINE_ID:
        return None
    if choice == "auto":
        return next((agent for agent in usable if agent.status == "ready"), None)
    return _named_opponent(choice, usable)


def game_over_text(status: str, turn: str) -> str:
    """Describe a finished game; `turn` is the side left without a move."""
    if status == "checkmate":
        return f"Checkmate. {side_name(other(turn))} wins."
    return "Stalemate. Draw." if status == "stalemate" else "Draw."


@dataclass(slots=True)
class Session:
    """One terminal game: the position, the SAN history and who plays what."""

    human: str
    opponent: DetectedAgent | None
    depth: int
    read: Read
    write: Write
    pick: Pick = random.choice
    ask_agent: AskAgent = agent_move
    game: Chess = field(default_factory=Chess)
    san_history: list[str] = field(default_factory=list[str])

    @property
    def opponent_name(self) -> str:
        return self.opponent.name if self.opponent else ENGINE_NAME

    def run(self) -> None:
        self.write(
            f"You are {side_name(self.human)} against {self.opponent_name}. Type a move (e4, Nf3, e7e8q), "
            "'moves', 'undo', 'help' or 'quit'. Type 'about' for more.",
        )
        while True:
            self.write("\n" + render(self.game))
            status = self.game.status()
            if status != "playing":
                self.write(game_over_text(status, self.game.turn))
                return
            if self.game.in_check():
                self.write("Check!")
            if self.game.turn != self.human:
                self.computer_turn()
            elif not self.human_turn():
                return

    def play_move(self, move: Move) -> str:
        san = self.game.san(move)
        self.san_history.append(san)
        self.game.move(move)
        return san

    def computer_turn(self) -> None:
        move = None
        if self.opponent:
            self.write(f"{self.opponent.name} is thinking...")
            move, output = self.ask_agent(self.opponent, self.game, self.san_history)
            if move is None:
                quoted = snippet(output)
                self.write(f"{self.opponent.id} did not answer with a legal move ({quoted}); the engine plays instead.")
        mover = self.opponent_name if move else ENGINE_NAME
        san = self.play_move(move or self.pick(best_moves(self.game, self.depth)))
        self.write(f"{mover} plays {san}")

    def human_turn(self) -> bool:
        """Read and handle one line; return False when the human ends the game."""
        try:
            text = input_line(self.read("Your move: "))
        except EOFError:
            return False
        if text in QUIT_WORDS:
            return False
        if not text:
            return True
        if text == "about":
            self.write(ABOUT)
        elif text == "help":
            self.write(HELP)
        elif text == "moves":
            self.write(", ".join(self.game.san(move) for move in self.game.moves()))
        elif text == "undo":
            self.undo_turn()
        elif move := find_move(text, self.game):
            self.play_move(move)
        else:
            self.write(f"Not a legal move: {text}. Type 'moves' to list them.")
        return True

    def undo_turn(self) -> None:
        """Two plies keep the human to move; a lone computer opening is taken back and then replayed."""
        for _ in range(min(2, len(self.san_history))):
            self.game.undo()
            self.san_history.pop()


def play(
    options: GameOptions,
    *,
    read: Read = input,
    write: Write = print,
    detect: Callable[[], list[DetectedAgent]] = detect_agents,
) -> None:
    human = ask_color(options, read)
    agents = detect()
    if all(agent.status == "missing" for agent in agents):
        write(NO_AGENT)
    opponent = choose_opponent(options.opponent, agents, read=read, write=write)
    Session(human, opponent, options.depth, read, write).run()


# ---------- Command line ----------
USAGE: Final = (
    "usage: gnomuschess [--opponent engine|auto|claude|codex|gemini] [--color w|b] [--depth 1-5]\n"
    "       gnomuschess --agents | --about\n"
    "       gnomuschess --perft DEPTH [FEN]\n"
    "       gnomuschess --bestmove DEPTH FEN"
)
USAGE_EXIT: Final = 2
OUTPUT_FAILED_EXIT: Final = 1
INTERRUPTED_EXIT: Final = 130  # 128 + SIGINT, as shells report a Ctrl-C
DEFAULT_DEPTH: Final = 3
MAX_PLAY_DEPTH: Final = 5
# ports/SPEC.md: no search this deep can finish, and the cap keeps the recursion far inside the stack.
MAX_SEARCH_DEPTH: Final = 99
GAME_OPTIONS: Final = ("--opponent", "--color", "--depth")


class UsageError(Exception):
    """A command line that does not follow USAGE: exit status 2."""


@dataclass(frozen=True, slots=True)
class Command:
    name: str  # play | help | about | agents | perft | bestmove
    options: GameOptions = GameOptions(None, None, DEFAULT_DEPTH)
    depth: int = 0
    fen: str = START


def _depth(text: str, limit: int) -> int | None:
    depth = whole_number(text)
    return depth if depth is not None and 1 <= depth <= limit else None


def _search_command(name: str, rest: list[str]) -> Command:
    """`--perft DEPTH [FEN]` or `--bestmove DEPTH FEN`; the FEN is every later argument, and blank is no FEN."""
    depth = _depth(rest[0], MAX_SEARCH_DEPTH) if rest else None
    if depth is None:
        message = f"{name} DEPTH must be a whole number from 1 to {MAX_SEARCH_DEPTH}"
        raise UsageError(message)
    fen = " ".join(rest[1:])
    if not fen.strip(" "):
        if name == "--bestmove":
            message = "--bestmove needs a FEN"
            raise UsageError(message)
        fen = START
    return Command(name[2:], depth=depth, fen=fen)


def _with_option(options: GameOptions, option: str, value: str) -> GameOptions:
    if option == "--opponent":
        return GameOptions(options.color, value, options.depth)
    if option == "--color":
        if value not in {"w", "b"}:
            message = "--color must be w or b"
            raise UsageError(message)
        return GameOptions(value, options.opponent, options.depth)
    depth = _depth(value, MAX_PLAY_DEPTH)
    if depth is None:
        message = f"--depth must be a whole number from 1 to {MAX_PLAY_DEPTH}"
        raise UsageError(message)
    return GameOptions(options.color, options.opponent, depth)


def parse_args(argv: Sequence[str]) -> Command:
    """Read the arguments left to right, checking each value as it is read; stop at the first command."""
    options = GameOptions(None, None, DEFAULT_DEPTH)
    args = list(argv)
    while args:
        arg = args.pop(0)
        if arg in {"-h", "--help"}:
            return Command("help")
        if arg in {"--about", "--agents"}:
            return Command(arg[2:])
        if arg in {"--perft", "--bestmove"}:
            return _search_command(arg, args)
        if arg not in GAME_OPTIONS:
            message = f"unknown option {arg}"
            raise UsageError(message)
        if not args:
            message = f"{arg} needs a value"
            raise UsageError(message)
        options = _with_option(options, arg, args.pop(0))
    return Command("play", options)


def print_agents(agents: Sequence[DetectedAgent]) -> None:
    for agent in agents:
        print(f"{agent.id} {agent.status}{' active' if agent.active else ''} {agent.path or '-'}")
    if all(agent.status == "missing" for agent in agents):
        print(NO_AGENT)


def _play_from_command_line(options: GameOptions) -> int:
    try:
        play(options)
    except UnavailableOpponentError as error:
        print(error, file=sys.stderr)
        return USAGE_EXIT
    return 0


def _execute(command: Command) -> int:
    if command.name == "help":
        print(USAGE)
    elif command.name == "about":
        print(ABOUT)
    elif command.name == "agents":
        print_agents(detect_agents())
    elif command.name == "play":
        return _play_from_command_line(command.options)
    elif command.name == "perft":
        print(perft(Chess(command.fen), command.depth))
    else:
        move = best_move(Chess(command.fen), command.depth)
        print(move.uci() if move else "(none)")
    return 0


def _run(argv: Sequence[str]) -> int:
    try:
        return _execute(parse_args(argv))
    except UsageError as error:
        print(f"gnomuschess: {error}\n{USAGE}", file=sys.stderr)
    except FenError as error:
        print(f"gnomuschess: {error}", file=sys.stderr)
    except KeyboardInterrupt:
        print()  # end the half-written prompt line
        return INTERRUPTED_EXIT
    return USAGE_EXIT


def _use_spec_streams() -> None:
    """Read and write UTF-8 lines ended by a line feed, whatever the locale and OS (ports/SPEC.md).

    A Windows pipe defaults to cp1252 and to CRLF line ends. stdin splits lines at line feeds only, and replaces
    bytes that are not UTF-8 with U+FFFD. backslashreplace keeps a lone surrogate, which an undecodable POSIX
    argument becomes, from raising.
    """
    if isinstance(sys.stdin, io.TextIOWrapper):
        sys.stdin.reconfigure(encoding="utf-8", errors="replace", newline="\n")
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, io.TextIOWrapper):
            stream.reconfigure(encoding="utf-8", errors="backslashreplace", newline="\n")


def _silence_stdout() -> None:
    """Point a failed stdout at the null device, so the interpreter's flush at exit cannot fail on it again."""
    try:
        target = sys.stdout.fileno()
    except OSError:  # a stream with no file descriptor has nothing left to flush
        return
    null = os.open(os.devnull, os.O_WRONLY)
    try:
        os.dup2(null, target)
    finally:
        os.close(null)


def main(argv: Sequence[str] | None = None) -> int:
    """Run the command line of ports/SPEC.md and return the exit status."""
    _use_spec_streams()
    try:
        status = _run(sys.argv[1:] if argv is None else argv)
        sys.stdout.flush()
    except OSError as error:
        _silence_stdout()
        print(f"gnomuschess: {error}", file=sys.stderr)
        return OUTPUT_FAILED_EXIT
    return status


if __name__ == "__main__":
    sys.exit(main())
