// Gnomus Chess rules (ports/SPEC.md). Squares are 0..63 with a1 = 0, h1 = 7, a8 = 56.
// make/unmake are the fast internal pair; move/undo also track the threefold-repetition keys.
#pragma once

#include <algorithm>
#include <array>
#include <cassert>
#include <cctype>
#include <cstddef>
#include <cstdint>
#include <initializer_list>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace gnomus {

inline constexpr std::string_view START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

inline constexpr int BOARD_WIDTH = 8;
inline constexpr int SQUARE_COUNT = BOARD_WIDTH * BOARD_WIDTH;
inline constexpr char WHITE = 'w';
inline constexpr char BLACK = 'b';

// Move flags.
inline constexpr unsigned CAPTURE = 1U;
inline constexpr unsigned EN_PASSANT = 2U;
inline constexpr unsigned DOUBLE_PUSH = 4U;
inline constexpr unsigned KINGSIDE_CASTLE = 8U;
inline constexpr unsigned QUEENSIDE_CASTLE = 16U;

// Castling rights, one bit per letter of "KQkq" in that order.
inline constexpr std::string_view CASTLING_LETTERS = "KQkq";
inline constexpr unsigned WHITE_KINGSIDE = 1U;
inline constexpr unsigned WHITE_QUEENSIDE = 2U;
inline constexpr unsigned BLACK_KINGSIDE = 4U;
inline constexpr unsigned BLACK_QUEENSIDE = 8U;

inline constexpr int FIFTY_MOVE_HALFMOVES = 100;
inline constexpr std::ptrdiff_t REPETITIONS_FOR_DRAW = 3;

using Step = std::array<int, 2>;  // {file delta, rank delta}
inline constexpr std::array<Step, 8> KNIGHT_STEPS{
    {{1, 2}, {2, 1}, {2, -1}, {1, -2}, {-1, -2}, {-2, -1}, {-2, 1}, {-1, 2}}};
// The first four are the rook directions, the last four the bishop directions.
inline constexpr std::array<Step, 8> KING_STEPS{{{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {1, 1}, {1, -1}, {-1, 1}, {-1, -1}}};
inline constexpr std::size_t ROOK_DIRECTIONS_END = 4;

struct Piece {
  char type = 0;  // pnbrqk, 0 for an empty square
  char color = 0;
};

struct Move {
  int from = 0;
  int to = 0;
  int captureSquare = 0;  // differs from `to` only for en passant
  unsigned flags = 0;
  char piece = 0;
  char captured = 0;
  char promotion = 0;
};

[[nodiscard]] inline int fileOf(int square) { return square % BOARD_WIDTH; }
[[nodiscard]] inline int rankOf(int square) { return square / BOARD_WIDTH; }
[[nodiscard]] inline char opponent(char color) { return color == WHITE ? BLACK : WHITE; }

// The square at (file, rank), or -1 off the board.
[[nodiscard]] inline int squareAt(int file, int rank) {
  const bool onBoard = file >= 0 && file < BOARD_WIDTH && rank >= 0 && rank < BOARD_WIDTH;
  return onBoard ? file + rank * BOARD_WIDTH : -1;
}

[[nodiscard]] inline std::string squareName(int square) {
  return {static_cast<char>('a' + fileOf(square)), static_cast<char>('1' + rankOf(square))};
}

[[nodiscard]] inline int squareFromName(std::string_view name) { return squareAt(name[0] - 'a', name[1] - '1'); }

[[nodiscard]] inline std::string uci(const Move &m) {
  std::string text = squareName(m.from) + squareName(m.to);
  if (m.promotion) text += m.promotion;
  return text;
}

[[nodiscard]] inline char pieceLetter(const Piece &p) {
  return p.color == WHITE ? static_cast<char>(std::toupper(static_cast<unsigned char>(p.type))) : p.type;
}

class Board {
 public:
  [[nodiscard]] Piece &operator[](int square) { return squares_[index(square)]; }
  [[nodiscard]] const Piece &operator[](int square) const { return squares_[index(square)]; }
  [[nodiscard]] auto begin() const { return squares_.begin(); }
  [[nodiscard]] auto end() const { return squares_.end(); }

  [[nodiscard]] bool holds(int square, char type, char color) const {
    const Piece &p = (*this)[square];
    return p.type == type && p.color == color;
  }

 private:
  static std::size_t index(int square) {
    assert(square >= 0 && square < SQUARE_COUNT);
    return static_cast<std::size_t>(square);
  }
  std::array<Piece, SQUARE_COUNT> squares_{};
};

namespace detail {

[[nodiscard]] inline bool stepAttacks(const Board &board, int square, const std::array<Step, 8> &steps, char type,
                                      char by) {
  return std::any_of(steps.begin(), steps.end(), [&](const Step &d) {
    const int from = squareAt(fileOf(square) + d[0], rankOf(square) + d[1]);
    return from >= 0 && board.holds(from, type, by);
  });
}

// True when the first piece along the ray from `square` is one of `by`'s `sliders` (e.g. "rq").
[[nodiscard]] inline bool rayAttacks(const Board &board, int square, const Step &d, std::string_view sliders, char by) {
  for (int f = fileOf(square) + d[0], r = rankOf(square) + d[1], s = squareAt(f, r); s >= 0;
       f += d[0], r += d[1], s = squareAt(f, r)) {
    const Piece &p = board[s];
    if (p.type) return p.color == by && sliders.find(p.type) != std::string_view::npos;
  }
  return false;
}

}  // namespace detail

[[nodiscard]] inline bool attacked(const Board &board, int square, char by) {
  const int pawnRank = rankOf(square) + (by == WHITE ? -1 : 1);
  for (const int fileStep : {-1, 1}) {
    const int from = squareAt(fileOf(square) + fileStep, pawnRank);
    if (from >= 0 && board.holds(from, 'p', by)) return true;
  }
  if (detail::stepAttacks(board, square, KNIGHT_STEPS, 'n', by) ||
      detail::stepAttacks(board, square, KING_STEPS, 'k', by))
    return true;
  for (std::size_t i = 0; i < KING_STEPS.size(); i++)
    if (detail::rayAttacks(board, square, KING_STEPS[i], i < ROOK_DIRECTIONS_END ? "rq" : "bq", by)) return true;
  return false;
}

[[nodiscard]] inline int kingSquare(const Board &board, char color) {
  const auto isKing = [&](const Piece &p) { return p.type == 'k' && p.color == color; };
  const auto king = std::find_if(board.begin(), board.end(), isKing);
  assert(king != board.end() && "a validated position always has both kings");
  return static_cast<int>(king - board.begin());
}

struct Position {
  Board board;
  char turn = WHITE;
  unsigned castling = 0;
  int ep = -1;
  int half = 0;
  int full = 1;
};

namespace detail {

inline constexpr std::size_t FEN_FIELDS_MIN = 4;
inline constexpr std::size_t FEN_FIELDS_MAX = 6;
inline constexpr std::size_t COUNTER_DIGITS_MAX = 6;

[[nodiscard]] inline std::vector<std::string> split(const std::string &text, char separator) {
  std::istringstream in(text);
  std::vector<std::string> parts;
  for (std::string part; std::getline(in, part, separator);) parts.push_back(part);
  return parts;
}

// FEN fields are separated by runs of U+0020 only (ports/SPEC.md); operator>> would also split on tabs and newlines.
[[nodiscard]] inline std::vector<std::string> splitFields(const std::string &text) {
  std::vector<std::string> fields;
  for (std::string &field : split(text, ' '))
    if (!field.empty()) fields.push_back(std::move(field));
  return fields;
}

// One FEN rank: piece letters and digits covering exactly eight squares.
[[nodiscard]] inline bool parseRank(std::string_view text, int rank, Board &board) {
  int file = 0;
  for (const char ch : text) {
    if (file >= BOARD_WIDTH) return false;
    if (ch >= '1' && ch <= '8') {
      file += ch - '0';
      continue;
    }
    if (std::string_view("pnbrqkPNBRQK").find(ch) == std::string_view::npos) return false;
    const bool white = std::isupper(static_cast<unsigned char>(ch)) != 0;
    const auto type = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    board[squareAt(file++, rank)] = Piece{type, white ? WHITE : BLACK};
  }
  return file == BOARD_WIDTH;
}

// Eight ranks, rank 8 first, with exactly one king per side.
[[nodiscard]] inline bool parsePlacement(const std::string &placement, Board &board) {
  const std::vector<std::string> ranks = split(placement, '/');
  assert(!placement.empty() && "FEN fields are never empty");
  const bool trailingSlash = placement.back() == '/';  // getline drops the empty rank after it
  if (ranks.size() != BOARD_WIDTH || trailingSlash) return false;
  for (int i = 0; i < BOARD_WIDTH; i++)
    if (!parseRank(ranks[static_cast<std::size_t>(i)], BOARD_WIDTH - 1 - i, board)) return false;
  const auto kings = [&](char color) {
    return std::count_if(board.begin(), board.end(), [&](const Piece &p) { return p.type == 'k' && p.color == color; });
  };
  return kings(WHITE) == 1 && kings(BLACK) == 1;
}

[[nodiscard]] inline std::optional<unsigned> parseCastling(std::string_view text) {
  if (text == "-") return 0U;
  if (text.size() > CASTLING_LETTERS.size()) return std::nullopt;
  unsigned rights = 0;
  for (const char ch : text) {
    const std::size_t bit = CASTLING_LETTERS.find(ch);
    if (bit == std::string_view::npos) return std::nullopt;
    rights |= 1U << bit;
  }
  return rights;
}

// An en passant square on its rank: 6 when White is to move, 3 when Black is. playableEnPassant checks the board.
[[nodiscard]] inline std::optional<int> parseEnPassant(std::string_view text, char turn) {
  if (text == "-") return -1;
  const char rank = turn == WHITE ? '6' : '3';
  if (text.size() != 2 || text[0] < 'a' || text[0] > 'h' || text[1] != rank) return std::nullopt;
  return squareFromName(text);
}

[[nodiscard]] inline std::optional<int> parseCounter(std::string_view text) {
  if (text.size() > COUNTER_DIGITS_MAX || text.find_first_not_of("0123456789") != std::string_view::npos)
    return std::nullopt;
  int value = 0;
  for (const char digit : text) value = value * 10 + (digit - '0');
  return value;
}

// The en passant square (-1 for none) is one the enemy pawn has just skipped: empty, with that pawn in front of it
// and the pawn's start square behind it empty. Any other square would let the capture erase a piece or take
// nothing. parseEnPassant has put the square on rank 3 or 6, so both neighbours are on the board.
[[nodiscard]] inline bool playableEnPassant(const Board &board, int ep, char turn) {
  if (ep < 0) return true;
  const int pushed = turn == WHITE ? -BOARD_WIDTH : BOARD_WIDTH;
  return board[ep].type == 0 && board[ep - pushed].type == 0 && board.holds(ep + pushed, 'p', opponent(turn));
}

}  // namespace detail

// The position a FEN describes, or nothing for anything ports/SPEC.md refuses. Besides the field shapes, a
// position must be reachable in play: the side that just moved is not in check, and an en passant square is one
// a pawn has just skipped.
[[nodiscard]] inline std::optional<Position> parseFen(const std::string &fen) {
  const std::vector<std::string> fields = detail::splitFields(fen);
  if (fields.size() < detail::FEN_FIELDS_MIN || fields.size() > detail::FEN_FIELDS_MAX) return std::nullopt;
  Position p;
  if (!detail::parsePlacement(fields[0], p.board) || (fields[1] != "w" && fields[1] != "b")) return std::nullopt;
  p.turn = fields[1][0];
  const std::optional<unsigned> castling = detail::parseCastling(fields[2]);
  const std::optional<int> ep = detail::parseEnPassant(fields[3], p.turn);
  const std::optional<int> half = fields.size() > 4 ? detail::parseCounter(fields[4]) : 0;
  const std::optional<int> full = fields.size() > 5 ? detail::parseCounter(fields[5]) : 1;
  if (!castling || !ep || !half || !full || !detail::playableEnPassant(p.board, *ep, p.turn)) return std::nullopt;
  if (attacked(p.board, kingSquare(p.board, opponent(p.turn)), p.turn)) return std::nullopt;
  p.castling = *castling;
  p.ep = *ep;
  p.half = *half;
  p.full = std::max(*full, 1);
  return p;
}

[[nodiscard]] inline bool validFen(const std::string &fen) { return parseFen(fen).has_value(); }

enum class Status : std::uint8_t { Playing, Checkmate, Stalemate, Draw };

class Chess : public Position {
 public:
  Chess() : Chess(std::string(START_FEN)) {}
  explicit Chess(const std::string &fen) { load(fen); }

  // Throws std::invalid_argument("bad FEN") for anything validFen refuses.
  void load(const std::string &fen) {
    const std::optional<Position> parsed = parseFen(fen);
    if (!parsed) throw std::invalid_argument("bad FEN");
    static_cast<Position &>(*this) = *parsed;
    history_.clear();
    keys_.assign(1, key());
  }

  [[nodiscard]] std::string fen() const {
    return key() + ' ' + std::to_string(half) + ' ' + std::to_string(full);
  }

  // The first four FEN fields: what threefold repetition compares.
  [[nodiscard]] std::string key() const {
    std::string rights;
    for (std::size_t bit = 0; bit < CASTLING_LETTERS.size(); bit++)
      if ((castling & (1U << bit)) != 0) rights += CASTLING_LETTERS[bit];
    return placement() + ' ' + turn + ' ' + (rights.empty() ? "-" : rights) + ' ' + (ep < 0 ? "-" : squareName(ep));
  }

  [[nodiscard]] bool inCheck() const { return attacked(board, kingSquare(board, turn), opponent(turn)); }

  [[nodiscard]] std::vector<Move> moves() {
    std::vector<Move> legal;
    const char us = turn;
    for (const Move &m : pseudoMoves()) {
      make(m);
      if (!attacked(board, kingSquare(board, us), opponent(us))) legal.push_back(m);
      unmake();
    }
    return legal;
  }

  void make(const Move &m) {
    history_.push_back({m, castling, ep, half, full, board[m.captureSquare]});
    const Piece piece = board[m.from];
    board[m.captureSquare] = Piece{};
    board[m.to] = m.promotion ? Piece{m.promotion, piece.color} : piece;
    board[m.from] = Piece{};
    if ((m.flags & KINGSIDE_CASTLE) != 0) board[m.to - 1] = std::exchange(board[m.to + 1], Piece{});
    if ((m.flags & QUEENSIDE_CASTLE) != 0) board[m.to + 1] = std::exchange(board[m.to - 2], Piece{});
    castling &= rightsKept(m.from) & rightsKept(m.to);
    ep = (m.flags & DOUBLE_PUSH) != 0 ? (m.from + m.to) / 2 : -1;
    half = piece.type == 'p' || m.captured ? 0 : half + 1;
    if (turn == BLACK) full++;
    turn = opponent(turn);
  }

  void unmake() {
    assert(!history_.empty());
    const Undo u = history_.back();
    history_.pop_back();
    const Move &m = u.move;
    turn = opponent(turn);
    board[m.from] = m.promotion ? Piece{'p', turn} : board[m.to];
    board[m.to] = Piece{};
    board[m.captureSquare] = u.captured;
    if ((m.flags & KINGSIDE_CASTLE) != 0) board[m.to + 1] = std::exchange(board[m.to - 1], Piece{});
    if ((m.flags & QUEENSIDE_CASTLE) != 0) board[m.to - 2] = std::exchange(board[m.to + 1], Piece{});
    castling = u.castling;
    ep = u.ep;
    half = u.half;
    full = u.full;
  }

  // Standard algebraic notation for a legal move in the current position.
  [[nodiscard]] std::string san(const Move &m) {
    std::string text;
    if ((m.flags & KINGSIDE_CASTLE) != 0) {
      text = "O-O";
    } else if ((m.flags & QUEENSIDE_CASTLE) != 0) {
      text = "O-O-O";
    } else if (m.piece == 'p') {
      if (m.captured) text = squareName(m.from).substr(0, 1) + "x";
      text += squareName(m.to);
      if (m.promotion) text += std::string("=") + pieceLetter(Piece{m.promotion, WHITE});
    } else {
      text = pieceLetter(Piece{m.piece, WHITE}) + disambiguation(m) + (m.captured ? "x" : "") + squareName(m.to);
    }
    make(m);
    const bool check = inCheck();
    const bool mate = check && moves().empty();
    unmake();
    return text + (mate ? "#" : check ? "+" : "");
  }

  void move(const Move &m) {
    make(m);
    keys_.push_back(key());
  }

  // Takes back the last move() and returns true, or returns false at the start of the game.
  bool undo() {
    if (history_.empty()) return false;
    keys_.pop_back();
    unmake();
    return true;
  }

  // Bare kings, or one minor piece (K+B v K+B is not called, as in every port).
  [[nodiscard]] bool insufficient() const {
    std::vector<char> rest;
    for (const Piece &p : board)
      if (p.type && p.type != 'k') rest.push_back(p.type);
    return rest.empty() || (rest.size() == 1 && (rest[0] == 'b' || rest[0] == 'n'));
  }

  [[nodiscard]] Status status() {
    if (moves().empty()) return inCheck() ? Status::Checkmate : Status::Stalemate;
    const std::string &now = keys_.back();
    const bool repeated = std::count(keys_.begin(), keys_.end(), now) >= REPETITIONS_FOR_DRAW;
    return half >= FIFTY_MOVE_HALFMOVES || insufficient() || repeated ? Status::Draw : Status::Playing;
  }

 private:
  struct Undo {
    Move move;
    unsigned castling;
    int ep, half, full;
    Piece captured;
  };

  // Castling rights that survive a move from or to `square` (a king or rook home square).
  [[nodiscard]] static unsigned rightsKept(int square) {
    switch (square) {
      case 0: return ~WHITE_QUEENSIDE;
      case 7: return ~WHITE_KINGSIDE;
      case 4: return ~(WHITE_KINGSIDE | WHITE_QUEENSIDE);
      case 56: return ~BLACK_QUEENSIDE;
      case 63: return ~BLACK_KINGSIDE;
      case 60: return ~(BLACK_KINGSIDE | BLACK_QUEENSIDE);
      default: return ~0U;
    }
  }

  // The first FEN field: ranks 8 to 1, digits for runs of empty squares.
  [[nodiscard]] std::string placement() const {
    std::string out;
    for (int rank = BOARD_WIDTH - 1; rank >= 0; rank--) {
      int empty = 0;
      for (int file = 0; file < BOARD_WIDTH; file++) {
        const Piece &p = board[squareAt(file, rank)];
        if (p.type && empty) out += static_cast<char>('0' + std::exchange(empty, 0));
        if (p.type) out += pieceLetter(p);
        else empty++;
      }
      if (empty) out += static_cast<char>('0' + empty);
      if (rank) out += '/';
    }
    return out;
  }

  // The SAN origin hint when another piece of the same kind can reach the same square.
  [[nodiscard]] std::string disambiguation(const Move &m) {
    bool rival = false;
    bool sameFile = false;
    bool sameRank = false;
    for (const Move &o : moves()) {
      if (o.piece != m.piece || o.to != m.to || o.from == m.from) continue;
      rival = true;
      sameFile = sameFile || fileOf(o.from) == fileOf(m.from);
      sameRank = sameRank || rankOf(o.from) == rankOf(m.from);
    }
    const std::string from = squareName(m.from);
    if (!rival) return "";
    if (!sameFile) return from.substr(0, 1);
    return sameRank ? from : from.substr(1);
  }

  void add(std::vector<Move> &out, int from, int to, unsigned flags, int captureSquare = -1, char promotion = 0) const {
    Move m;
    m.from = from;
    m.to = to;
    m.flags = flags;
    m.captureSquare = captureSquare < 0 ? to : captureSquare;
    m.piece = board[from].type;
    m.captured = board[m.captureSquare].type;
    m.promotion = promotion;
    out.push_back(m);
  }

  // Generation order is pinned: bestMove breaks ties among equal scores in this order.
  [[nodiscard]] std::vector<Move> pseudoMoves() const {
    std::vector<Move> out;
    for (int s = 0; s < SQUARE_COUNT; s++) {
      const Piece &p = board[s];
      if (!p.type || p.color != turn) continue;
      if (p.type == 'p') {
        pawnMoves(s, out);
      } else if (p.type == 'n') {
        stepMoves(s, KNIGHT_STEPS, out);
      } else if (p.type == 'k') {
        stepMoves(s, KING_STEPS, out);
        castlingMoves(s, out);
      } else {
        slideMoves(s, p.type, out);
      }
    }
    return out;
  }

  // A pawn reaching the last rank becomes a queen, rook, bishop or knight, in that order.
  void addPawnMove(std::vector<Move> &out, int from, int to, unsigned flags) const {
    const int lastRank = turn == WHITE ? BOARD_WIDTH - 1 : 0;
    if (rankOf(to) != lastRank) return add(out, from, to, flags);
    for (const char promotion : {'q', 'r', 'b', 'n'}) add(out, from, to, flags, -1, promotion);
  }

  void pawnMoves(int s, std::vector<Move> &out) const {
    const int dir = turn == WHITE ? 1 : -1;
    const int startRank = turn == WHITE ? 1 : BOARD_WIDTH - 2;
    const int one = squareAt(fileOf(s), rankOf(s) + dir);
    if (one >= 0 && !board[one].type) {
      addPawnMove(out, s, one, 0);
      const int two = squareAt(fileOf(s), rankOf(s) + 2 * dir);
      if (rankOf(s) == startRank && !board[two].type) add(out, s, two, DOUBLE_PUSH);
    }
    for (const int fileStep : {-1, 1}) {
      const int to = squareAt(fileOf(s) + fileStep, rankOf(s) + dir);
      if (to < 0) continue;
      if (board[to].type && board[to].color != turn) addPawnMove(out, s, to, CAPTURE);
      else if (to == ep) add(out, s, to, CAPTURE | EN_PASSANT, to - dir * BOARD_WIDTH);
    }
  }

  void stepMoves(int s, const std::array<Step, 8> &steps, std::vector<Move> &out) const {
    for (const Step &d : steps) {
      const int to = squareAt(fileOf(s) + d[0], rankOf(s) + d[1]);
      if (to < 0) continue;
      const Piece &target = board[to];
      if (!target.type) add(out, s, to, 0);
      else if (target.color != turn) add(out, s, to, CAPTURE);
    }
  }

  void slideMoves(int s, char type, std::vector<Move> &out) const {
    const std::size_t first = type == 'b' ? ROOK_DIRECTIONS_END : 0;
    const std::size_t last = type == 'r' ? ROOK_DIRECTIONS_END : KING_STEPS.size();
    for (std::size_t i = first; i < last; i++) {
      const Step &d = KING_STEPS[i];
      for (int f = fileOf(s) + d[0], r = rankOf(s) + d[1], to = squareAt(f, r); to >= 0;
           f += d[0], r += d[1], to = squareAt(f, r)) {
        if (!board[to].type) {
          add(out, s, to, 0);
          continue;
        }
        if (board[to].color != turn) add(out, s, to, CAPTURE);
        break;
      }
    }
  }

  // Castling needs the right, empty squares between king and rook, the rook at home, and a king that
  // neither starts in, passes through nor lands on an attacked square.
  void castlingMoves(int s, std::vector<Move> &out) const {
    const int home = turn == WHITE ? 0 : SQUARE_COUNT - BOARD_WIDTH;
    if (s != home + 4) return;
    const unsigned kingside = turn == WHITE ? WHITE_KINGSIDE : BLACK_KINGSIDE;
    const unsigned queenside = turn == WHITE ? WHITE_QUEENSIDE : BLACK_QUEENSIDE;
    const auto empty = [&](std::initializer_list<int> offsets) {
      return std::all_of(offsets.begin(), offsets.end(), [&](int o) { return !board[home + o].type; });
    };
    const auto safe = [&](std::initializer_list<int> offsets) {
      const auto underAttack = [&](int o) { return attacked(board, home + o, opponent(turn)); };
      return std::none_of(offsets.begin(), offsets.end(), underAttack);
    };
    if ((castling & kingside) != 0 && empty({5, 6}) && board.holds(home + 7, 'r', turn) && safe({4, 5, 6}))
      add(out, s, home + 6, KINGSIDE_CASTLE);
    if ((castling & queenside) != 0 && empty({1, 2, 3}) && board.holds(home, 'r', turn) && safe({4, 3, 2}))
      add(out, s, home + 2, QUEENSIDE_CASTLE);
  }

  std::vector<Undo> history_;
  std::vector<std::string> keys_;
};

// Leaf nodes at `depth` plies; perft(c, 0) is 1.
[[nodiscard]] inline std::uint64_t perft(Chess &c, int depth) {
  const std::vector<Move> moves = c.moves();
  if (depth <= 1) return depth == 1 ? moves.size() : 1;
  std::uint64_t nodes = 0;
  for (const Move &m : moves) {
    c.make(m);
    nodes += perft(c, depth - 1);
    c.unmake();
  }
  return nodes;
}

}  // namespace gnomus
