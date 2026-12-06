package main

import (
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// perftRow matches a row of the perft table in ports/SPEC.md, the one copy of the expected counts.
var perftRow = regexp.MustCompile("^\\| `([^`]+)` \\| ((?:\\d+:\\d+ ?)+) \\|$")

type perftCase struct {
	fen    string
	counts []int // counts[i] is the node count at depth i+1
}

func specPerftCases(t *testing.T) []perftCase {
	t.Helper()
	spec, err := os.ReadFile("../SPEC.md")
	if err != nil {
		t.Fatal(err)
	}
	var cases []perftCase
	for _, line := range strings.Split(strings.ReplaceAll(string(spec), "\r\n", "\n"), "\n") {
		row := perftRow.FindStringSubmatch(line)
		if row == nil {
			continue
		}
		pc := perftCase{fen: row[1]}
		for _, pair := range strings.Fields(row[2]) {
			depth, nodes, _ := strings.Cut(pair, ":")
			if want, err := strconv.Atoi(depth); err != nil || want != len(pc.counts)+1 {
				t.Fatalf("SPEC.md perft row %q: depths must run 1, 2, 3...", line)
			}
			n, err := strconv.Atoi(nodes)
			if err != nil {
				t.Fatal(err)
			}
			pc.counts = append(pc.counts, n)
		}
		cases = append(cases, pc)
	}
	if len(cases) == 0 {
		t.Fatal("no perft table found in ports/SPEC.md")
	}
	return cases
}

func TestPerftMatchesSpecAndRestoresThePosition(t *testing.T) {
	for _, tc := range specPerftCases(t) {
		c := mustLoad(t, tc.fen)
		for i, want := range tc.counts {
			if got := Perft(c, i+1); got != want {
				t.Errorf("%s depth %d: got %d want %d", tc.fen, i+1, got, want)
			}
		}
		if c.FEN() != tc.fen {
			t.Errorf("make/unmake changed %s into %s", tc.fen, c.FEN())
		}
	}
}

func TestLoadAcceptsTheStrictFEN(t *testing.T) {
	cases := []struct{ name, fen, normalised string }{
		{"start", StartFEN, StartFEN},
		{"counters optional", "4k3/8/8/8/8/8/8/4K3 w - -", "4k3/8/8/8/8/8/8/4K3 w - - 0 1"},
		{"full-move 0 becomes 1", "4k3/8/8/8/8/8/8/4K3 w - - 3 0", "4k3/8/8/8/8/8/8/4K3 w - - 3 1"},
		{"extra spaces", "  4k3/8/8/8/8/8/8/4K3   b  -  -  7  9 ", "4k3/8/8/8/8/8/8/4K3 b - - 7 9"},
		{"en passant on rank 3 with black to move", "4k3/8/8/8/4P3/8/8/4K3 b - e3", "4k3/8/8/8/4P3/8/8/4K3 b - e3 0 1"},
		{"en passant on rank 6 with white to move",
			"4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1"},
		{"castling letters in any order",
			"r3k2r/8/8/8/8/8/8/R3K2R w qkQK - 0 1", "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"},
		{"side to move in check", "4k3/8/8/8/8/8/8/4K2r w - - 0 1", "4k3/8/8/8/8/8/8/4K2r w - - 0 1"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := mustLoad(t, tc.fen).FEN(); got != tc.normalised {
				t.Fatalf("got %q want %q", got, tc.normalised)
			}
		})
	}
}

type fenCase struct {
	accept      bool
	reason, fen string
}

// specFENCases reads ports/fen-cases.txt, the strict FEN cases every port and the conformance gate share.
func specFENCases(t *testing.T) []fenCase {
	t.Helper()
	text, err := os.ReadFile("../fen-cases.txt")
	if err != nil {
		t.Fatal(err)
	}
	var cases []fenCase
	for _, line := range strings.Split(strings.ReplaceAll(string(text), "\r\n", "\n"), "\n") {
		if strings.TrimSpace(line) == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Split(line, " | ")
		if len(fields) != 3 || (fields[0] != "accept" && fields[0] != "refuse") {
			t.Fatalf("not a FEN case: %q", line)
		}
		cases = append(cases, fenCase{accept: fields[0] == "accept", reason: fields[1], fen: unescapeFEN(t, fields[2])})
	}
	return cases
}

// fenEscape is how fen-cases.txt writes a character it must not hold as itself: a tab, a no-break space, a space
// at the end of a line.
var fenEscape = regexp.MustCompile(`\\u\{([0-9A-Fa-f]{1,6})\}`)

func unescapeFEN(t *testing.T, fen string) string {
	t.Helper()
	return fenEscape.ReplaceAllStringFunc(fen, func(escape string) string {
		code, err := strconv.ParseUint(fenEscape.FindStringSubmatch(escape)[1], 16, 32)
		if err != nil {
			t.Fatal(err)
		}
		return string(rune(code))
	})
}

func TestLoadAcceptsTheSharedAcceptCases(t *testing.T) {
	for _, tc := range specFENCases(t) {
		if !tc.accept {
			continue
		}
		t.Run(tc.reason, func(t *testing.T) {
			if _, err := NewChess(tc.fen); err != nil {
				t.Fatalf("%s: %v", tc.fen, err)
			}
		})
	}
}

func TestLoadRefusesTheSharedRefuseCasesAndKeepsThePosition(t *testing.T) {
	cases := []fenCase{{reason: "empty", fen: ""}}
	for _, tc := range specFENCases(t) {
		if !tc.accept {
			cases = append(cases, tc)
		}
	}
	for _, tc := range cases {
		t.Run(tc.reason, func(t *testing.T) {
			c := mustLoad(t, StartFEN)
			err := c.Load(tc.fen)
			if err == nil || !strings.Contains(err.Error(), "bad FEN") {
				t.Fatalf("want a bad FEN error, got %v", err)
			}
			if c.FEN() != StartFEN {
				t.Fatalf("a refused FEN changed the position to %s", c.FEN())
			}
		})
	}
}

func TestSAN(t *testing.T) {
	cases := []struct{ name, fen, uci, san string }{
		{"knight", StartFEN, "g1f3", "Nf3"},
		{"pawn push", StartFEN, "e2e4", "e4"},
		{"pawn capture", "4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1", "e4d5", "exd5"},
		{"en passant", "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "e5d6", "exd6"},
		{"promotion", "8/4P3/8/8/8/8/k7/4K3 w - - 0 1", "e7e8q", "e8=Q"},
		{"under-promotion", "8/4P3/8/8/8/8/k7/4K3 w - - 0 1", "e7e8n", "e8=N"},
		{"capture", "4k3/8/8/3p4/8/8/8/3QK3 w - - 0 1", "d1d5", "Qxd5"},
		{"kingside castling", "4k3/8/8/8/8/8/8/4K2R w K - 0 1", "e1g1", "O-O"},
		{"queenside castling with check", "r3k3/8/8/8/8/8/8/3K4 b q - 0 1", "e8c8", "O-O-O+"},
		{"check", "4k3/8/8/8/8/8/8/R3K3 w - - 0 1", "a1a8", "Ra8+"},
		{"mate", backRankMate, "a1a8", "Ra8#"},
		{"rivals on other files: file", "4k3/8/8/8/8/8/8/1N2KN2 w - - 0 1", "b1d2", "Nbd2"},
		{"rival on the same file: rank", "4k3/8/8/R7/8/8/8/R3K3 w - - 0 1", "a1a3", "R1a3"},
		{"rivals on the same file and rank: square", "4k3/8/8/8/8/Q7/8/Q1Q1K3 w - - 0 1", "a1b2", "Qa1b2"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := mustLoad(t, tc.fen)
			m := legalMove(t, c, tc.uci)
			if got := c.SAN(m); got != tc.san {
				t.Fatalf("got %s want %s", got, tc.san)
			}
			if c.FEN() != mustLoad(t, tc.fen).FEN() {
				t.Fatalf("SAN changed the position to %s", c.FEN())
			}
		})
	}
}

func legalMove(t *testing.T, c *Chess, uci string) Move {
	t.Helper()
	for _, m := range c.Moves() {
		if UCI(m) == uci {
			return m
		}
	}
	t.Fatalf("%s is not legal in %s", uci, c.FEN())
	return Move{}
}

func TestParseMove(t *testing.T) {
	const castling = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"
	cases := []struct{ name, fen, text, uci string }{
		{"SAN", StartFEN, "Nf3", "g1f3"},
		{"UCI", StartFEN, "g1f3", "g1f3"},
		{"UCI in capitals", StartFEN, "G1F3", "g1f3"},
		{"spaces are the caller's to trim", StartFEN, " e4", ""},
		{"check mark not needed", StartFEN, "e4+", "e2e4"},
		{"decorations anywhere", StartFEN, "*`N.f'3\"`*", "g1f3"},
		{"check mark kept", backRankMate, "Ra8#", "a1a8"},
		{"check mark dropped", backRankMate, "Ra8", "a1a8"},
		{"promotion", "8/4P3/8/8/8/8/k7/4K3 w - - 0 1", "e8=R", "e7e8r"},
		{"castling with letters", castling, "O-O", "e1g1"},
		{"castling with zeros", castling, "0-0", "e1g1"},
		{"long castling with zeros", castling, "0-0-0", "e1c1"},
		{"annotation is not a move", StartFEN, "e4!", ""},
		{"illegal", StartFEN, "e5", ""},
		{"off the board", StartFEN, "Ke9", ""},
		{"empty", StartFEN, "", ""},
		{"only decorations", StartFEN, "**", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m, ok := mustLoad(t, tc.fen).ParseMove(tc.text)
			if got := moveText(m, ok); got != tc.uci {
				t.Fatalf("%q: got %q want %q", tc.text, got, tc.uci)
			}
		})
	}
}

// moveText is the UCI of m, or "" when there is no move.
func moveText(m Move, ok bool) string {
	if !ok {
		return ""
	}
	return UCI(m)
}

func TestStatus(t *testing.T) {
	cases := []struct {
		name, fen string
		moves     []string
		want      string
	}{
		{"start", StartFEN, nil, "playing"},
		{"fool's mate", StartFEN, []string{"f3", "e5", "g4", "Qh4#"}, "checkmate"},
		{"stalemate", "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", nil, "stalemate"},
		{"bare kings", "8/8/4k3/8/8/4K3/8/8 w - - 0 1", nil, "draw"},
		{"king and knight", "8/8/4k3/8/8/4K3/8/6N1 w - - 0 1", nil, "draw"},
		{"king and bishop", "8/8/4k3/8/8/4K3/8/6B1 w - - 0 1", nil, "draw"},
		{"king and two knights can still mate", "8/8/4k3/8/8/4K3/8/5NN1 w - - 0 1", nil, "playing"},
		{"king and rook", "8/8/4k3/8/8/4K3/8/6R1 w - - 0 1", nil, "playing"},
		{"99 quiet plies", "8/8/4k3/8/8/4K3/8/6R1 w - - 99 80", nil, "playing"},
		{"fifty-move rule", "8/8/4k3/8/8/4K3/8/6R1 w - - 100 80", nil, "draw"},
		{"position seen twice", StartFEN, []string{"Nf3", "Nf6", "Ng1", "Ng8"}, "playing"},
		{"threefold repetition", StartFEN, []string{"Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "Ng8"}, "draw"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := mustLoad(t, tc.fen)
			playMoves(t, c, tc.moves...)
			if got := c.Status(); got != tc.want {
				t.Fatalf("got %s want %s", got, tc.want)
			}
		})
	}
}

func TestMoveUpdatesCountersCastlingAndEnPassant(t *testing.T) {
	cases := []struct {
		name, fen string
		moves     []string
		want      string
	}{
		{"double push sets en passant", StartFEN, []string{"e4"},
			"rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1"},
		{"black move ends the full move", StartFEN, []string{"e4", "Nf6"},
			"rnbqkb1r/pppppppp/5n2/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 1 2"},
		{"en passant removes the passed pawn", "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", []string{"exd6"},
			"4k3/8/3P4/8/8/8/8/4K3 b - - 0 1"},
		{"castling moves the rook and drops both rights", "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 3 1", []string{"O-O"},
			"r3k2r/8/8/8/8/8/8/R4RK1 b kq - 4 1"},
		{"long castling moves the rook", "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1", []string{"O-O-O"},
			"2kr3r/8/8/8/8/8/8/R3K2R w KQ - 1 2"},
		{"rook move drops one right", "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", []string{"Rb1"},
			"r3k2r/8/8/8/8/8/8/1R2K2R b Kkq - 1 1"},
		{"capturing a rook drops its right", "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", []string{"Rxa8+"},
			"R3k2r/8/8/8/8/8/8/4K2R b Kk - 0 1"},
		{"promotion", "8/4P3/8/8/8/8/k7/4K3 w - - 5 1", []string{"e8=Q"},
			"4Q3/8/8/8/8/8/k7/4K3 b - - 0 1"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := mustLoad(t, tc.fen)
			playMoves(t, c, tc.moves...)
			if got := c.FEN(); got != tc.want {
				t.Fatalf("got  %s\nwant %s", got, tc.want)
			}
			for range tc.moves {
				c.Undo()
			}
			if got := c.FEN(); got != mustLoad(t, tc.fen).FEN() {
				t.Fatalf("undo left %s", got)
			}
		})
	}
}

func TestUndoReportsWhetherThereWasAMove(t *testing.T) {
	c := mustLoad(t, StartFEN)
	if c.Undo() {
		t.Fatal("undo at the start should report no move")
	}
	playMoves(t, c, "e4")
	if !c.Undo() || c.FEN() != StartFEN {
		t.Fatalf("undo after e4 left %s", c.FEN())
	}
}

func TestUndoForgetsTheRepetitionsItTakesBack(t *testing.T) {
	c := mustLoad(t, StartFEN)
	playMoves(t, c, "Nf3", "Nf6", "Ng1", "Ng8")
	c.Undo()
	playMoves(t, c, "Ng8") // the start position again: twice, not three times
	if got := c.Status(); got != "playing" {
		t.Fatalf("got %s want playing", got)
	}
}

func TestLegalMovesNeverLeaveTheKingInCheck(t *testing.T) {
	// The e2 knight is pinned by the e8 rook; the king may not step onto the d-file the queen covers.
	c := mustLoad(t, "3qr1k1/8/8/8/8/8/4N3/4K3 w - - 0 1")
	var got []string
	for _, m := range c.Moves() {
		got = append(got, UCI(m))
	}
	if want := "e1f1 e1f2"; strings.Join(got, " ") != want {
		t.Fatalf("got %v want %s", got, want)
	}
}

func TestCastlingNeedsRightsEmptySquaresRookAndSafety(t *testing.T) {
	cases := []struct {
		name, fen string
		want      []string // castling moves, as UCI
	}{
		{"both sides", "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1", []string{"e1g1", "e1c1"}},
		{"no rights", "4k3/8/8/8/8/8/8/R3K2R w - - 0 1", nil},
		{"blocked", "4k3/8/8/8/8/8/8/RN2K1NR w KQ - 0 1", nil},
		{"rook missing", "4k3/8/8/8/8/8/8/4K3 w KQ - 0 1", nil},
		{"king in check", "4k3/8/8/8/8/8/4r3/R3K2R w KQ - 0 1", nil},
		{"through check", "4k3/8/8/8/8/8/5r2/R3K2R w KQ - 0 1", []string{"e1c1"}},
		{"king not home", "4k3/8/8/8/8/8/8/R2K3R w KQ - 0 1", nil},
		{"black", "r3k2r/8/8/8/8/8/8/4K3 b kq - 0 1", []string{"e8g8", "e8c8"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var got []string
			for _, m := range mustLoad(t, tc.fen).Moves() {
				if m.Kind == castleKingside || m.Kind == castleQueenside {
					got = append(got, UCI(m))
				}
			}
			if strings.Join(got, " ") != strings.Join(tc.want, " ") {
				t.Fatalf("got %v want %v", got, tc.want)
			}
		})
	}
}
