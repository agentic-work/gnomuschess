// Rules: perft against the published counts, FEN parsing and printing, special moves, SAN and game status.
#include <algorithm>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>

#include "chess.hpp"
#include "check.hpp"
#include "spec_fixtures.hpp"

using gnomus::Chess;
using gnomus::Move;
using gnomus::Status;

namespace {

// The legal move with this UCI text; the test fails loudly if there is none.
Move legal(Chess &c, const std::string &text) {
  const std::vector<Move> moves = c.moves();
  const auto found = std::find_if(moves.begin(), moves.end(), [&](const Move &m) { return gnomus::uci(m) == text; });
  if (found == moves.end()) throw std::logic_error("not a legal move here: " + text);
  return *found;
}

void play(Chess &c, std::initializer_list<const char *> moves) {
  for (const char *m : moves) c.move(legal(c, m));
}

std::vector<std::string> ucis(Chess &c) {
  std::vector<std::string> out;
  for (const Move &m : c.moves()) out.push_back(gnomus::uci(m));
  std::sort(out.begin(), out.end());
  return out;
}

bool hasMove(Chess &c, const std::string &text) {
  const std::vector<std::string> all = ucis(c);
  return std::find(all.begin(), all.end(), text) != all.end();
}

}  // namespace

TEST("perft: node counts match the ports/SPEC.md table") {
  for (const support::PerftRow &row : support::specPerftRows()) {
    Chess c{row.fen};
    for (std::size_t depth = 1; depth <= row.nodes.size(); depth++)
      CHECK_EQ(gnomus::perft(c, static_cast<int>(depth)), row.nodes[depth - 1]);
    CHECK_EQ(c.fen(), row.fen);
  }
}

// https://www.chessprogramming.org/Perft_Results: position 4 mirrored, position 6 and a black promotion storm.
TEST("perft: node counts match the published tables beyond SPEC.md") {
  const std::vector<support::PerftRow> table = {
    {"r2q1rk1/pP1p2pp/Q4n2/bbp1p3/Np6/1B3NBn/pPPP1PPP/R3K2R b KQ - 0 1", {6, 264, 9467}},
    {"r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10", {46, 2079, 89890}},
    {"n1n5/PPPk4/8/8/8/8/4Kppp/5N1N b - - 0 1", {24, 496, 9483}},
  };
  for (const support::PerftRow &row : table) {
    Chess c{row.fen};
    for (std::size_t depth = 1; depth <= row.nodes.size(); depth++)
      CHECK_EQ(gnomus::perft(c, static_cast<int>(depth)), row.nodes[depth - 1]);
    CHECK_EQ(c.fen(), row.fen);
  }
}

TEST("perft: depth 0 counts the position itself") {
  Chess c;
  CHECK_EQ(gnomus::perft(c, 0), std::uint64_t{1});
}

TEST("fen: printing a parsed position gives the same FEN back") {
  for (const char *fen : {"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                          "r3k2r/8/8/8/8/8/8/R3K2R b Kq - 12 40", "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2",
                          "8/8/8/8/4p3/8/8/K6k b - - 99 120"})
    CHECK_EQ(Chess(fen).fen(), std::string(fen));
}

TEST("fen: missing counters default to 0 and 1, and a zero move number becomes 1") {
  CHECK_EQ(Chess("4k3/8/8/8/8/8/8/4K3 w - -").fen(), std::string("4k3/8/8/8/8/8/8/4K3 w - - 0 1"));
  CHECK_EQ(Chess("4k3/8/8/8/8/8/8/4K3 w - - 7").fen(), std::string("4k3/8/8/8/8/8/8/4K3 w - - 7 1"));
  CHECK_EQ(Chess("4k3/8/8/8/8/8/8/4K3 w - - 0 0").fen(), std::string("4k3/8/8/8/8/8/8/4K3 w - - 0 1"));
}

TEST("fen: runs of spaces separate the fields and are written back as one") {
  CHECK_EQ(Chess("  4k3/8/8/8/8/8/8/4K3  b  -   - 3 9 ").fen(), std::string("4k3/8/8/8/8/8/8/4K3 b - - 3 9"));
}

TEST("fen: everything outside the strict grammar is refused") {
  const std::vector<std::string> refused = {
    "",                                                   // no fields
    "4k3/8/8/8/8/8/8/4K3 w -",                            // three fields
    "4k3/8/8/8/8/8/8/4K3 w - - 0 1 extra",                // seven fields
    "4k3/8/8/8/8/8/8 w - - 0 1",                          // seven ranks
    "4k3/8/8/8/8/8/8/8/4K3 w - - 0 1",                    // nine ranks
    "4k3/8/8/8/8/8/8/4K3/ w - - 0 1",                     // a trailing slash
    "/4k3/8/8/8/8/8/8/4K3 w - - 0 1",                     // a leading slash
    "4k3/8/8/8/8/8/7/4K3 w - - 0 1",                      // a short rank
    "4k3/8/8/8/8/8/9/4K3 w - - 0 1",                      // a digit past 8
    "4k3/8/8/8/8/8/44P/4K3 w - - 0 1",                    // a rank too wide
    "4k3/8/8/8/8/8/8/4K3P w - - 0 1",                     // a piece past the h-file
    "4k3/8/8/8/8/8/8/4X3 w - - 0 1",                      // unknown piece letter
    "4k3/8/8/8/8/8/8/04K3 w - - 0 1",                     // a zero
    "4k3/8/8/8/8/8/8/4K2 w - - 0 1",                      // a short last rank
    "8/8/8/8/8/8/8/4K3 w - - 0 1",                        // no black king
    "4kk2/8/8/8/8/8/8/4K3 w - - 0 1",                     // two black kings
    "4k3/8/8/8/8/8/8/4K3 x - - 0 1",                      // side to move
    "4k3/8/8/8/8/8/8/4K3 w KQkqK - 0 1",                  // five castling letters
    "4k3/8/8/8/8/8/8/4K3 w X - 0 1",                      // castling letter
    "4k3/8/8/8/8/8/8/4K3 w - e4 0 1",                     // en passant rank
    "4k3/8/8/8/8/8/8/4K3 w - i6 0 1",                     // en passant file
    "4k3/8/8/8/8/8/8/4K3 w - e66 0 1",                    // en passant length
    "4k3/8/8/8/8/8/8/4K3 w - E6 0 1",                     // en passant file in capitals
    "4k3/8/8/8/8/8/8/4K3 w - - x 1",                      // half-move counter
    "4k3/8/8/8/8/8/8/4K3 w - - 0 1234567",                // seven-digit move number
    "4k3/8/8/8/8/8/8/4K3 w - - -1 1",                     // negative counter
  };
  for (const std::string &fen : refused) {
    CHECK(!gnomus::validFen(fen));
    bool threw = false;
    try {
      const Chess c(fen);
    } catch (const std::invalid_argument &e) {
      threw = std::string(e.what()) == "bad FEN";
    }
    CHECK(threw);
  }
}

// The verdict is printed with the reason, so a failing case names itself.
TEST("fen: every case in ports/fen-cases.txt gets its verdict") {
  for (const support::FenCase &fenCase : support::fenCases()) {
    const std::string expected = std::string(fenCase.accept ? "accept" : "refuse") + " | " + fenCase.reason;
    CHECK_EQ(std::string(gnomus::validFen(fenCase.fen) ? "accept" : "refuse") + " | " + fenCase.reason, expected);
  }
}

TEST("squares: names, UCI text and off-board coordinates") {
  CHECK_EQ(gnomus::squareName(0), std::string("a1"));
  CHECK_EQ(gnomus::squareName(63), std::string("h8"));
  CHECK_EQ(gnomus::squareFromName("e4"), 28);
  CHECK_EQ(gnomus::squareAt(8, 0), -1);
  CHECK_EQ(gnomus::squareAt(0, -1), -1);
  Move promotion;
  promotion.from = gnomus::squareFromName("e7");
  promotion.to = gnomus::squareFromName("e8");
  promotion.promotion = 'q';
  CHECK_EQ(gnomus::uci(promotion), std::string("e7e8q"));
}

TEST("castling: both sides castle and the rook jumps over") {
  Chess c("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
  c.move(legal(c, "e1g1"));
  CHECK_EQ(c.fen(), std::string("r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1"));
  c.move(legal(c, "e8c8"));
  CHECK_EQ(c.fen(), std::string("2kr3r/8/8/8/8/8/8/R4RK1 w - - 2 2"));
  CHECK(c.undo() && c.undo());
  CHECK_EQ(c.fen(), std::string("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"));
}

TEST("castling: not out of, through or into check, and not over a piece") {
  Chess inCheck("4k3/4r3/8/8/8/8/8/R3K2R w KQ - 0 1");
  CHECK(!hasMove(inCheck, "e1g1"));
  Chess through("4k3/8/8/8/8/8/5r2/R3K2R w KQ - 0 1");  // f1 is attacked through f2
  CHECK(!hasMove(through, "e1g1"));
  CHECK(hasMove(through, "e1c1"));
  Chess into("4k3/8/8/8/8/8/2r5/R3K2R w KQ - 0 1");  // c1 is attacked
  CHECK(!hasMove(into, "e1c1"));
  CHECK(hasMove(into, "e1g1"));
  Chess blocked("4k3/8/8/8/8/8/8/RN2K1NR w KQ - 0 1");
  CHECK(!hasMove(blocked, "e1g1"));
  CHECK(!hasMove(blocked, "e1c1"));
}

TEST("castling: needs the right and the rook still at home") {
  Chess noRights("4k3/8/8/8/8/8/8/R3K2R w - - 0 1");
  CHECK(!hasMove(noRights, "e1g1"));
  Chess noRook("4k3/8/8/8/8/8/8/R3K3 w KQ - 0 1");
  CHECK(!hasMove(noRook, "e1g1"));
  CHECK(hasMove(noRook, "e1c1"));
  Chess noQueensideRook("4k3/8/8/8/8/8/8/4K2R w KQ - 0 1");
  CHECK(!hasMove(noQueensideRook, "e1c1"));
  CHECK(hasMove(noQueensideRook, "e1g1"));
}

TEST("castling: rights are lost by moving the king or a rook, or losing a rook") {
  Chess king("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
  play(king, {"e1e2"});
  CHECK_EQ(king.fen(), std::string("r3k2r/8/8/8/8/8/4K3/R6R b kq - 1 1"));
  Chess rook("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
  play(rook, {"h1h8"});  // captures the h8 rook: White loses K, Black loses k
  CHECK_EQ(rook.fen(), std::string("r3k2R/8/8/8/8/8/8/R3K3 b Qq - 0 1"));
  Chess blackRook("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1");
  play(blackRook, {"a8a1"});
  CHECK_EQ(blackRook.fen(), std::string("4k2r/8/8/8/8/8/8/r3K2R w Kk - 0 2"));
}

TEST("en passant: captures the passed pawn, only right after the double push, and undoes") {
  Chess c("4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1");
  play(c, {"d7d5"});
  CHECK_EQ(c.fen(), std::string("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2"));
  const Move capture = legal(c, "e5d6");
  CHECK((capture.flags & gnomus::EN_PASSANT) != 0);
  c.move(capture);
  CHECK_EQ(c.fen(), std::string("4k3/8/3P4/8/8/8/8/4K3 b - - 0 2"));
  CHECK(c.undo());
  CHECK_EQ(c.fen(), std::string("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2"));
  Chess later("4k3/8/8/3pP3/8/8/8/4K3 w - - 0 2");
  CHECK(!hasMove(later, "e5d6"));
}

TEST("promotion: all four pieces, on a push and on a capture, and undo restores the pawn") {
  Chess c("1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1");
  const std::vector<std::string> all = ucis(c);
  for (const char *m : {"a7a8q", "a7a8r", "a7a8b", "a7a8n", "a7b8q", "a7b8r", "a7b8b", "a7b8n"})
    CHECK(std::find(all.begin(), all.end(), m) != all.end());
  play(c, {"a7b8n"});
  CHECK_EQ(c.fen(), std::string("1N2k3/8/8/8/8/8/8/4K3 b - - 0 1"));
  CHECK(c.undo());
  CHECK_EQ(c.fen(), std::string("1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1"));
}

// The FEN grammar of ports/SPEC.md allows a pawn on its last rank; it simply has no move.
TEST("pawns: a pawn standing on its last rank has no moves") {
  Chess c("P3k3/8/8/8/8/8/8/4K3 w - - 0 1");
  for (const std::string &m : ucis(c)) CHECK(m.rfind("a8", 0) != 0);
}

TEST("pins: a pinned piece may not leave the line to its king") {
  Chess c("4k3/4r3/8/8/8/8/4B3/4K3 w - - 0 1");
  for (const std::string &m : ucis(c)) CHECK(m.rfind("e2", 0) != 0);
}

TEST("san: pawn moves, captures, promotions, castling and check marks") {
  struct Row {
    const char *fen;
    const char *uci;
    const char *san;
  };
  const std::vector<Row> table = {
    {"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "e2e4", "e4"},
    {"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "g1f3", "Nf3"},
    {"4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1", "e4d5", "exd5"},
    {"1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1", "a7a8q", "a8=Q"},
    {"1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1", "a7b8q", "axb8=Q+"},
    {"1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1", "a7b8n", "axb8=N"},
    {"r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1g1", "O-O"},
    {"r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1c1", "O-O-O"},
    {"4k3/8/8/8/8/8/8/R3K3 w - - 0 1", "a1a8", "Ra8+"},
    {"6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", "a1a8", "Ra8#"},
    {"4k3/8/8/8/8/8/3qB3/6K1 b - - 0 1", "d2e2", "Qxe2"},
  };
  for (const Row &row : table) {
    Chess c{std::string(row.fen)};
    CHECK_EQ(c.san(legal(c, row.uci)), std::string(row.san));
    CHECK_EQ(c.fen(), std::string(row.fen));
  }
}

TEST("san: disambiguates by file, then rank, then the full square") {
  Chess byFile("4k3/8/8/8/8/8/8/N1N1K3 w - - 0 1");
  CHECK_EQ(byFile.san(legal(byFile, "a1b3")), std::string("Nab3"));
  Chess byRank("4k3/8/8/8/R7/8/R7/4K3 w - - 0 1");
  CHECK_EQ(byRank.san(legal(byRank, "a4a3")), std::string("R4a3"));
  Chess bySquare("7k/8/8/8/2Q1Q3/8/2Q5/4K3 w - - 0 1");
  CHECK_EQ(bySquare.san(legal(bySquare, "c4d3")), std::string("Qc4d3"));
}

TEST("status: checkmate, stalemate and still playing") {
  Chess fools;
  play(fools, {"f2f3", "e7e5", "g2g4", "d8h4"});
  CHECK(fools.status() == Status::Checkmate);
  CHECK(Chess("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1").status() == Status::Stalemate);
  CHECK(Chess().status() == Status::Playing);
}

TEST("status: insufficient material is bare kings or a single minor piece") {
  struct Row {
    const char *fen;
    Status status;
  };
  const std::vector<Row> table = {
    {"8/8/4k3/8/8/4K3/8/8 w - - 0 1", Status::Draw},
    {"8/8/4k3/8/8/4KB2/8/8 w - - 0 1", Status::Draw},
    {"8/8/4k3/8/8/4KN2/8/8 w - - 0 1", Status::Draw},
    {"8/8/4k3/8/8/4KR2/8/8 w - - 0 1", Status::Playing},
    {"8/8/4kb2/8/8/4KB2/8/8 w - - 0 1", Status::Playing},
    {"8/8/4k3/8/8/4KP2/8/8 w - - 0 1", Status::Playing},
  };
  for (const Row &row : table) CHECK(Chess(row.fen).status() == row.status);
}

TEST("status: the fifty-move rule draws at 100 half-moves") {
  Chess c("4k3/8/8/8/8/8/8/R3K3 w - - 99 80");
  CHECK(c.status() == Status::Playing);
  play(c, {"a1a2"});
  CHECK(c.status() == Status::Draw);
}

TEST("status: the third repetition draws, and undo forgets it") {
  Chess c;
  play(c, {"g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1"});
  CHECK(c.status() == Status::Playing);
  play(c, {"f6g8"});
  CHECK(c.status() == Status::Draw);
  CHECK(c.undo());
  CHECK(c.status() == Status::Playing);
}

TEST("undo: nothing to take back at the start") {
  Chess c;
  CHECK(!c.undo());
  CHECK_EQ(c.fen(), std::string(gnomus::START_FEN));
}

TEST("check: inCheck is about the side to move") {
  CHECK(Chess("4k3/8/8/8/8/8/8/4K2r w - - 0 1").inCheck());
  CHECK(!Chess("4k3/8/8/8/8/8/8/R3K3 b - - 0 1").inCheck());
  CHECK(Chess("4k3/8/8/8/8/5n2/8/4K3 w - - 0 1").inCheck());
  CHECK(Chess("4k3/8/8/8/8/8/3p4/4K3 w - - 0 1").inCheck());
  CHECK(Chess("4k3/8/8/8/1b6/8/8/4K3 w - - 0 1").inCheck());
}
