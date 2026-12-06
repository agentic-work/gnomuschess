// Engine: evaluation symmetry, move ordering, search results and the exact-tie-only randomness of bestMove.
#include <optional>
#include <string>
#include <vector>

#include "check.hpp"
#include "engine.hpp"
#include "support.hpp"

using gnomus::Chess;
using gnomus::Move;

namespace {

std::string bestUci(const std::string &fen, int depth, const gnomus::TiePicker &pick) {
  Chess c(fen);
  const std::optional<Move> m = gnomus::bestMove(c, depth, pick);
  return m ? gnomus::uci(*m) : "(none)";
}

}  // namespace

TEST("evaluate: the start position is level and scores are from the side to move's view") {
  CHECK_EQ(gnomus::evaluate(Chess()), 0);
  const int whiteUp = gnomus::evaluate(Chess("4k3/8/8/8/8/8/8/3QK3 w - - 0 1"));
  CHECK(whiteUp > 800);
  CHECK_EQ(gnomus::evaluate(Chess("4k3/8/8/8/8/8/8/3QK3 b - - 0 1")), -whiteUp);
}

TEST("evaluate: mirrored positions score the same for the side to move") {
  CHECK_EQ(gnomus::evaluate(Chess("4k3/8/8/8/3N4/8/8/4K3 w - - 0 1")),
           gnomus::evaluate(Chess("4k3/8/8/3n4/8/8/8/4K3 b - - 0 1")));
}

TEST("pieceValue: material per SPEC, kings and empty squares count nothing") {
  CHECK_EQ(gnomus::pieceValue('p'), 100);
  CHECK_EQ(gnomus::pieceValue('n'), 320);
  CHECK_EQ(gnomus::pieceValue('b'), 330);
  CHECK_EQ(gnomus::pieceValue('r'), 500);
  CHECK_EQ(gnomus::pieceValue('q'), 900);
  CHECK_EQ(gnomus::pieceValue('k'), 0);
  CHECK_EQ(gnomus::pieceValue(0), 0);
}

TEST("ordering: promotions, then the most valuable victim by the least valuable attacker, then quiet moves") {
  Chess c("q3k3/1P6/8/8/8/8/8/Q3K3 w - - 0 1");
  std::vector<Move> moves = c.moves();
  gnomus::detail::orderMoves(moves);
  CHECK_EQ(gnomus::uci(moves[0]), std::string("b7a8q"));  // promotion and capture of a queen
  CHECK_EQ(gnomus::uci(moves[4]), std::string("a1a8"));   // queen takes queen: the best plain capture
  CHECK_EQ(gnomus::uci(moves[5]), std::string("b7b8q"));  // a quiet promotion
  CHECK(!moves.back().captured && !moves.back().promotion);
}

TEST("bestmove: back-rank mate at every depth, whatever the tie-break") {
  for (int depth = 1; depth <= 3; depth++) {
    CHECK_EQ(bestUci("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", depth, support::firstTie()), std::string("a1a8"));
    CHECK_EQ(bestUci("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", depth, [](std::size_t n) { return n - 1; }),
             std::string("a1a8"));
  }
}

TEST("bestmove: takes a hanging queen") {
  CHECK_EQ(bestUci("4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1", 1, support::firstTie()), std::string("d1d5"));
}

TEST("bestmove: quiescence sees the recapture of a defended pawn") {
  CHECK(bestUci("4k3/8/2p5/3p4/8/8/8/3QK3 w - - 0 1", 1, support::firstTie()) != "d1d5");
}

// Black chooses Nxe4 here at depth 1 only with SPEC's four plies of quiescence; with two it chooses another move.
TEST("bestmove: quiescence follows captures four plies deep, whatever the tie-break") {
  const std::string fen = "rnbqkb1r/pp1ppppp/5n2/2p5/3PP3/1P6/P1P2PPP/RNBQKBNR b KQkq e3 0 3";
  CHECK_EQ(bestUci(fen, 1, support::firstTie()), std::string("f6e4"));
  CHECK_EQ(bestUci(fen, 1, [](std::size_t n) { return n - 1; }), std::string("f6e4"));
}

TEST("bestmove: nothing when the side to move has no legal move") {
  CHECK_EQ(bestUci("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", 2, support::firstTie()), std::string("(none)"));
}

TEST("bestmove: the picker chooses among exact ties only") {
  std::size_t offered = 0;
  const gnomus::TiePicker count = [&](std::size_t n) {
    offered = n;
    return std::size_t{0};
  };
  static_cast<void>(bestUci(std::string(gnomus::START_FEN), 1, count));
  CHECK(offered > 1);
  offered = 0;
  static_cast<void>(bestUci("4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1", 1, count));
  CHECK_EQ(offered, std::size_t{1});
}

TEST("bestmove: different tie-breaks pick different equal moves") {
  const std::string first = bestUci(std::string(gnomus::START_FEN), 1, support::firstTie());
  const std::string last = bestUci(std::string(gnomus::START_FEN), 1, [](std::size_t n) { return n - 1; });
  CHECK(first != last);
}

TEST("bestmove: the random picker always returns an index below the tie count") {
  const gnomus::TiePicker pick = gnomus::randomTiePicker();
  for (std::size_t ties = 1; ties <= 8; ties++)
    for (int draw = 0; draw < 100; draw++) CHECK(pick(ties) < ties);
}

TEST("quiesce: with no plies left it returns the static evaluation") {
  Chess c("4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1");
  CHECK_EQ(gnomus::quiesce(c, -2 * gnomus::MATE_SCORE, 2 * gnomus::MATE_SCORE, 0), gnomus::evaluate(c));
  CHECK(gnomus::quiesce(c, -2 * gnomus::MATE_SCORE, 2 * gnomus::MATE_SCORE, 1) > gnomus::evaluate(c));
}

TEST("search: a mated side scores minus mate plus the ply") {
  Chess mated("7k/6Q1/6K1/8/8/8/8/8 b - - 0 1");
  CHECK_EQ(gnomus::search(mated, 2, -2 * gnomus::MATE_SCORE, 2 * gnomus::MATE_SCORE, 3), -gnomus::MATE_SCORE + 3);
  Chess stalemated("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1");
  CHECK_EQ(gnomus::search(stalemated, 2, -2 * gnomus::MATE_SCORE, 2 * gnomus::MATE_SCORE, 0), 0);
}

TEST("bestmove: plays into a mate in two that no reply escapes") {
  Chess c("k7/8/2K5/8/8/8/8/7R w - - 0 1");
  const std::optional<Move> m = gnomus::bestMove(c, 3, support::firstTie());
  REQUIRE(m.has_value());
  c.move(*m);
  CHECK(!c.moves().empty());
  for (const Move &reply : c.moves()) {
    c.make(reply);
    CHECK(gnomus::search(c, 1, -2 * gnomus::MATE_SCORE, 2 * gnomus::MATE_SCORE, 0) >= gnomus::MATE_SCORE - 2);
    c.unmake();
  }
}
