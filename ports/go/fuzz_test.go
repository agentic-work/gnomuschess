// Native fuzz targets. Their seeds run as ordinary tests on every `go test`; crashers that
// `go test -fuzz` finds land in testdata/fuzz and become regression tests from then on.
package main

import (
	"regexp"
	"slices"
	"strings"
	"testing"
)

var fuzzSeedFENs = []string{
	StartFEN,
	backRankMate,
	"r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
	"8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
	"r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
	"rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8",
	"4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1",
	"4k3/8/4N3/3P4/8/8/8/4K3 w - e6 0 1",
	"4k3/8/8/8/8/8/8/r3K3 b - - 0 1",
	"KQkq/8/8/8/8/8/8/8 w KQkq - 0 1",
	"",
}

// FuzzFEN: any string is either refused with "bad FEN" or loads a position whose FEN reloads to
// itself, whose legal moves leave the mover out of check, and which make/unmake restores exactly.
func FuzzFEN(f *testing.F) {
	for _, fen := range fuzzSeedFENs {
		f.Add(fen)
	}
	f.Fuzz(func(t *testing.T, fen string) {
		c, err := NewChess(fen)
		if err != nil {
			if !strings.Contains(err.Error(), "bad FEN") {
				t.Fatalf("error %q does not say bad FEN", err)
			}
			return
		}
		saved := c.FEN()
		if again := mustLoad(t, saved).FEN(); again != saved {
			t.Fatalf("FEN %q reloads as %q", saved, again)
		}
		us := c.Turn
		for _, m := range c.Moves() {
			c.Make(m)
			if c.Attacked(c.KingSq(us), other(us)) {
				t.Fatalf("%s leaves the king in check in %s", UCI(m), saved)
			}
			c.Unmake()
			if c.FEN() != saved {
				t.Fatalf("make/unmake of %s turned %s into %s", UCI(m), saved, c.FEN())
			}
		}
	})
}

// FuzzParseAgentMove: no reply crashes the parser, and an accepted reply is always a legal move.
func FuzzParseAgentMove(f *testing.F) {
	seeds := []string{"MOVE: e4", "move: **Nf3**", "\x1b[1mMOVE:\x1b[0m e2e4", "MOVE: 0-0-0", "MOVE:", "MOVE: \x1b]0;x"}
	for _, reply := range seeds {
		f.Add(StartFEN, reply)
	}
	f.Fuzz(func(t *testing.T, fen, reply string) {
		c, err := NewChess(fen)
		if err != nil {
			return
		}
		if m, ok := ParseAgentMove(c, reply); ok && !slices.Contains(c.Moves(), m) {
			t.Fatalf("%q was accepted as %s, which is not legal in %s", reply, UCI(m), fen)
		}
	})
}

var sanShape = regexp.MustCompile(`^(O-O(-O)?|[NBRQK][a-h]?[1-8]?x?[a-h][1-8]|([a-h]x)?[a-h][1-8](=[NBRQ])?)[+#]?$`)

// FuzzSAN plays the game the fuzzer's bytes choose (each byte picks a legal move) and checks every
// move on the way: SAN is well formed, names exactly one legal move, and parses back to it, as UCI does.
func FuzzSAN(f *testing.F) {
	for _, fen := range fuzzSeedFENs {
		f.Add(fen, []byte{0, 7, 3, 250, 12, 1})
	}
	f.Fuzz(func(t *testing.T, fen string, choices []byte) {
		c, err := NewChess(fen)
		if err != nil {
			return
		}
		for _, choice := range choices {
			moves := c.Moves()
			if len(moves) == 0 {
				return
			}
			for _, m := range moves {
				checkSAN(t, c, m)
			}
			c.Move(moves[int(choice)%len(moves)])
		}
	})
}

func checkSAN(t *testing.T, c *Chess, m Move) {
	t.Helper()
	san := c.SAN(m)
	if !sanShape.MatchString(san) {
		t.Fatalf("SAN %q of %s in %s is malformed", san, UCI(m), c.FEN())
	}
	if got, ok := c.ParseMove(san); !ok || got != m {
		t.Fatalf("SAN %q of %s in %s parses as %s", san, UCI(m), c.FEN(), moveText(got, ok))
	}
	if got, ok := c.ParseMove(UCI(m)); !ok || got != m {
		t.Fatalf("UCI %s in %s parses as %s", UCI(m), c.FEN(), moveText(got, ok))
	}
}
