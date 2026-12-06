"""Shared test data: the perft table in ports/SPEC.md and the strict FEN cases in ports/fen-cases.txt."""

from __future__ import annotations

import os
import re
from dataclasses import dataclass

from gnomuschess import Chess

PORTS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
SPEC_PATH = os.path.join(PORTS_DIR, "SPEC.md")
FEN_CASES_PATH = os.path.join(PORTS_DIR, "fen-cases.txt")
# fen-cases.txt writes a character it must not hold as itself (a tab, a no-break space, a trailing space) as \u{hex}.
FEN_ESCAPE = re.compile(r"\\u\{([0-9A-Fa-f]{1,6})\}")
PERFT_ROW = re.compile(r"^\| `(?P<fen>[^`]+)` \| (?P<counts>\d+:\d+(?: \d+:\d+)*) \|$", re.MULTILINE)
BACK_RANK_MATE = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1"


@dataclass(frozen=True)
class PerftCase:
    fen: str
    depth: int
    nodes: int


def perft_cases() -> list[PerftCase]:
    with open(SPEC_PATH, encoding="utf-8") as spec:
        rows = PERFT_ROW.findall(spec.read())
    return [
        PerftCase(fen, int(depth), int(nodes))
        for fen, counts in rows
        for depth, nodes in (pair.split(":") for pair in counts.split())
    ]


@dataclass(frozen=True)
class FenCase:
    accept: bool
    reason: str
    fen: str


def fen_cases() -> list[FenCase]:
    """Read `verdict | reason | FEN` lines, skipping comments and blank lines."""
    cases = []
    with open(FEN_CASES_PATH, encoding="utf-8") as text:
        for line in text.read().splitlines():
            if not line.strip() or line.startswith("#"):
                continue
            verdict, reason, fen = line.split(" | ")
            if verdict not in {"accept", "refuse"}:
                message = f"not a FEN case: {line}"
                raise ValueError(message)
            cases.append(FenCase(verdict == "accept", reason, FEN_ESCAPE.sub(lambda hit: chr(int(hit[1], 16)), fen)))
    return cases


def spec_positions() -> list[str]:
    return list(dict.fromkeys(case.fen for case in perft_cases()))


def play_out(fen: str, choices: list[int]) -> Chess:
    """Play, for each choice, the legal move at that index (modulo the move count)."""
    game = Chess(fen)
    for choice in choices:
        moves = game.moves()
        if not moves:
            break
        game.move(moves[choice % len(moves)])
    return game


def mirror_fen(fen: str) -> str:
    """Swap the colours and flip the board top to bottom: the same position for the other side."""
    placement, turn, castling, en_passant, half, full = fen.split()
    flipped = "/".join(reversed(placement.swapcase().split("/")))
    rights = "".join(sorted(castling.swapcase(), key="KQkq-".index))
    target = en_passant if en_passant == "-" else en_passant[0] + {"3": "6", "6": "3"}[en_passant[1]]
    return f"{flipped} {'b' if turn == 'w' else 'w'} {rights} {target} {half} {full}"
