// Gnomus engine (ports/SPEC.md): negamax alpha-beta, captures-only quiescence, MVV-LVA ordering, material plus
// Tomasz Michniewski's piece-square tables. The search is deterministic; only bestMove's tie-break is random.
#pragma once

#include <algorithm>
#include <array>
#include <cassert>
#include <cstddef>
#include <functional>
#include <optional>
#include <random>
#include <string_view>
#include <vector>

#include "chess.hpp"

namespace gnomus {

inline constexpr int MATE_SCORE = 100000;
inline constexpr int QUIESCENCE_PLIES = 4;
inline constexpr int PROMOTION_ORDER_BONUS = 800;
inline constexpr int VICTIM_ORDER_WEIGHT = 10;

// Chooses one of `count` equally good moves: returns an index below `count`.
using TiePicker = std::function<std::size_t(std::size_t count)>;

[[nodiscard]] inline TiePicker randomTiePicker() {
  return [](std::size_t count) {
    static std::mt19937 generator{std::random_device{}()};
    return std::uniform_int_distribution<std::size_t>(0, count - 1)(generator);
  };
}

[[nodiscard]] inline int pieceValue(char type) {
  switch (type) {
    case 'p': return 100;
    case 'n': return 320;
    case 'b': return 330;
    case 'r': return 500;
    case 'q': return 900;
    default: return 0;
  }
}

namespace detail {

inline constexpr std::string_view PST_ORDER = "pnbrqk";

// Piece-square tables from White's view, a8 first (row 0 = rank 8), in PST_ORDER.
inline constexpr std::array<std::array<int, SQUARE_COUNT>, 6> PIECE_SQUARE{{
  {  // pawn
      0,   0,   0,   0,   0,   0,   0,   0,
     50,  50,  50,  50,  50,  50,  50,  50,
     10,  10,  20,  30,  30,  20,  10,  10,
      5,   5,  10,  25,  25,  10,   5,   5,
      0,   0,   0,  20,  20,   0,   0,   0,
      5,  -5, -10,   0,   0, -10,  -5,   5,
      5,  10,  10, -20, -20,  10,  10,   5,
      0,   0,   0,   0,   0,   0,   0,   0,
  },
  {  // knight
    -50, -40, -30, -30, -30, -30, -40, -50,
    -40, -20,   0,   0,   0,   0, -20, -40,
    -30,   0,  10,  15,  15,  10,   0, -30,
    -30,   5,  15,  20,  20,  15,   5, -30,
    -30,   0,  15,  20,  20,  15,   0, -30,
    -30,   5,  10,  15,  15,  10,   5, -30,
    -40, -20,   0,   5,   5,   0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50,
  },
  {  // bishop
    -20, -10, -10, -10, -10, -10, -10, -20,
    -10,   0,   0,   0,   0,   0,   0, -10,
    -10,   0,   5,  10,  10,   5,   0, -10,
    -10,   5,   5,  10,  10,   5,   5, -10,
    -10,   0,  10,  10,  10,  10,   0, -10,
    -10,  10,  10,  10,  10,  10,  10, -10,
    -10,   5,   0,   0,   0,   0,   5, -10,
    -20, -10, -10, -10, -10, -10, -10, -20,
  },
  {  // rook
      0,   0,   0,   0,   0,   0,   0,   0,
      5,  10,  10,  10,  10,  10,  10,   5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
      0,   0,   0,   5,   5,   0,   0,   0,
  },
  {  // queen
    -20, -10, -10,  -5,  -5, -10, -10, -20,
    -10,   0,   0,   0,   0,   0,   0, -10,
    -10,   0,   5,   5,   5,   5,   0, -10,
     -5,   0,   5,   5,   5,   5,   0,  -5,
      0,   0,   5,   5,   5,   5,   0,  -5,
    -10,   5,   5,   5,   5,   5,   0, -10,
    -10,   0,   5,   0,   0,   0,   0, -10,
    -20, -10, -10,  -5,  -5, -10, -10, -20,
  },
  {  // king
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20,
    -10, -20, -20, -20, -20, -20, -20, -10,
     20,  20,   0,   0,   0,   0,  20,  20,
     20,  30,  10,   0,   0,  10,  30,  20,
  },
}};

[[nodiscard]] inline int pieceSquare(const Piece &p, int square) {
  const int row = p.color == WHITE ? BOARD_WIDTH - 1 - rankOf(square) : rankOf(square);
  const int cell = row * BOARD_WIDTH + fileOf(square);
  return PIECE_SQUARE[PST_ORDER.find(p.type)][static_cast<std::size_t>(cell)];
}

[[nodiscard]] inline int orderKey(const Move &m) {
  const int capture = m.captured ? pieceValue(m.captured) * VICTIM_ORDER_WEIGHT - pieceValue(m.piece) : 0;
  return capture + (m.promotion ? PROMOTION_ORDER_BONUS : 0);
}

// Most valuable victim, least valuable attacker first; stable, so equal keys keep generation order.
inline void orderMoves(std::vector<Move> &moves) {
  std::stable_sort(moves.begin(), moves.end(), [](const Move &a, const Move &b) { return orderKey(a) > orderKey(b); });
}

}  // namespace detail

// Material plus piece-square score from the side to move's view.
[[nodiscard]] inline int evaluate(const Chess &c) {
  int score = 0;
  for (int s = 0; s < SQUARE_COUNT; s++) {
    const Piece &p = c.board[s];
    if (!p.type) continue;
    const int value = pieceValue(p.type) + detail::pieceSquare(p, s);
    score += p.color == WHITE ? value : -value;
  }
  return c.turn == WHITE ? score : -score;
}

[[nodiscard]] inline int quiesce(Chess &c, int alpha, int beta, int pliesLeft) {
  const int standPat = evaluate(c);
  if (standPat >= beta || pliesLeft == 0) return standPat;
  alpha = std::max(alpha, standPat);
  std::vector<Move> captures;
  for (const Move &m : c.moves())
    if (m.captured) captures.push_back(m);
  detail::orderMoves(captures);
  for (const Move &m : captures) {
    c.make(m);
    const int score = -quiesce(c, -beta, -alpha, pliesLeft - 1);
    c.unmake();
    if (score >= beta) return score;
    alpha = std::max(alpha, score);
  }
  return alpha;
}

[[nodiscard]] inline int search(Chess &c, int depth, int alpha, int beta, int ply) {
  std::vector<Move> moves = c.moves();
  if (moves.empty()) return c.inCheck() ? -MATE_SCORE + ply : 0;
  if (depth == 0) return quiesce(c, alpha, beta, QUIESCENCE_PLIES);
  int best = -2 * MATE_SCORE;
  detail::orderMoves(moves);
  for (const Move &m : moves) {
    c.make(m);
    const int score = -search(c, depth - 1, -beta, -alpha, ply + 1);
    c.unmake();
    best = std::max(best, score);
    alpha = std::max(alpha, score);
    if (alpha >= beta) break;
  }
  return best;
}

// Random only among exact ties. The window (-inf, -(best - 1)) keeps every score that reaches the best
// exact; a worse move fails low to a bound strictly below it. Never add noise to scores: noise on a bound
// can lift a worse move above a mate. Nothing when the side to move has no legal move.
[[nodiscard]] inline std::optional<Move> bestMove(Chess &c, int depth, const TiePicker &pick) {
  constexpr int infinity = 2 * MATE_SCORE;
  std::vector<Move> moves = c.moves();
  std::vector<Move> ties;
  detail::orderMoves(moves);
  int best = -infinity;
  for (const Move &m : moves) {
    c.make(m);
    const int score = -search(c, depth - 1, -infinity, -(best - 1), 1);
    c.unmake();
    if (score > best) {
      best = score;
      ties.assign(1, m);
    } else if (score == best) {
      ties.push_back(m);
    }
  }
  if (ties.empty()) return std::nullopt;
  const std::size_t chosen = pick(ties.size());
  assert(chosen < ties.size());
  return ties[chosen];
}

}  // namespace gnomus
