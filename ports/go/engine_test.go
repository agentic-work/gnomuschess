package main

import "testing"

func TestBestMoveFindsTheBackRankMateWhateverThePick(t *testing.T) {
	for depth := 1; depth <= 3; depth++ {
		for _, pick := range []func(int) int{firstPick, lastPick} {
			if m, _ := BestMove(mustLoad(t, backRankMate), depth, pick); UCI(m) != "a1a8" {
				t.Fatalf("depth %d: got %s want a1a8", depth, UCI(m))
			}
		}
	}
}

func TestBestMoveLetsPickChooseAmongTiedMoves(t *testing.T) {
	var tied int
	record := func(n int) int { tied = n; return n - 1 }
	last, _ := BestMove(mustLoad(t, StartFEN), 1, record)
	first, _ := BestMove(mustLoad(t, StartFEN), 1, firstPick)
	if tied < 2 || UCI(first) == UCI(last) {
		t.Fatalf("want several tied moves told apart by pick, got %d tied, first %s, last %s",
			tied, UCI(first), UCI(last))
	}
}

func TestBestMoveWithNoLegalMove(t *testing.T) {
	if m, ok := BestMove(mustLoad(t, "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"), 2, firstPick); ok {
		t.Fatalf("stalemate has no best move, got %s", UCI(m))
	}
}

func TestBestMoveSeesTheRecaptureThroughQuiescence(t *testing.T) {
	// Qxd5 wins a pawn and loses the queen to cxd5; only the quiescence search sees the recapture at depth 1.
	if m, _ := BestMove(mustLoad(t, "4k3/8/2p5/3p4/8/8/8/3QK3 w - - 0 1"), 1, firstPick); UCI(m) == "d1d5" {
		t.Fatal("the engine took a defended pawn with its queen")
	}
}

// specQuiescencePlies is "captures only, 4 plies" from ports/SPEC.md, written out so that changing the
// engine's own constant fails these tests instead of moving the expectation with it.
const specQuiescencePlies = 4

// referenceQuiesce is quiescence without pruning: the better of standing pat and every capture, plies deep.
func referenceQuiesce(c *Chess, plies int) int {
	best := evaluate(c)
	if plies == 0 {
		return best
	}
	for _, m := range c.Moves() {
		if m.Captured != 0 {
			c.Make(m)
			best = max(best, -referenceQuiesce(c, plies-1))
			c.Unmake()
		}
	}
	return best
}

func TestSearchFollowsCapturesFourPliesPastTheHorizon(t *testing.T) {
	// A capture chain whose value changes with every extra ply, so the limit is the only thing that fixes it.
	c := mustLoad(t, "r1bqk2r/pppp1p1p/2n1Bb2/8/1PP2p2/N3PQ2/P2P3P/R1BnK1NR b KQkq - 0 11")
	want := referenceQuiesce(c, specQuiescencePlies)
	for _, plies := range []int{specQuiescencePlies - 1, specQuiescencePlies + 1, 2 * specQuiescencePlies} {
		if referenceQuiesce(c, plies) == want {
			t.Fatalf("the position scores the same at %d plies, so it cannot tell the limit apart", plies)
		}
	}
	if got := search(c, 0, -infinity, infinity, 0); got != want {
		t.Fatalf("search at the horizon = %d, want %d (the %d-ply reference)", got, want, specQuiescencePlies)
	}
}

func TestBestMoveAtDepthOneDependsOnFourPliesOfQuiescence(t *testing.T) {
	// Black chooses Nxe4 here only with four plies of quiescence; with two it chooses another move.
	const fen = "rnbqkb1r/pp1ppppp/5n2/2p5/3PP3/1P6/P1P2PPP/RNBQKBNR b KQkq e3 0 3"
	for _, pick := range []func(int) int{firstPick, lastPick} {
		if m, _ := BestMove(mustLoad(t, fen), 1, pick); UCI(m) != "f6e4" {
			t.Fatalf("got %s want f6e4", UCI(m))
		}
	}
}

func TestBestMovePrefersTheFasterMate(t *testing.T) {
	// Qf8 mates at once; Qa1+ Kg8 Qa8 mates a move later and is generated first.
	if m, _ := BestMove(mustLoad(t, "7k/8/6K1/8/8/8/8/5Q2 w - - 0 1"), 3, firstPick); UCI(m) != "f1f8" {
		t.Fatalf("got %s want f1f8", UCI(m))
	}
}

func TestBestMoveMatesInsteadOfStalemating(t *testing.T) {
	// Qf7 stalemates the bare king; Qf8 mates it.
	if m, _ := BestMove(mustLoad(t, "7k/8/6K1/8/8/8/8/5Q2 w - - 0 1"), 2, firstPick); UCI(m) != "f1f8" {
		t.Fatalf("got %s want f1f8", UCI(m))
	}
}

func TestEvaluate(t *testing.T) {
	cases := []struct {
		name, fen string
		want      func(score int) bool
	}{
		{"start is level", StartFEN, func(s int) bool { return s == 0 }},
		{"extra queen for the side to move", "3qk3/8/8/8/8/8/8/3QK2Q w - - 0 1", func(s int) bool { return s > 800 }},
		{"extra queen for the other side", "3qk3/8/8/8/8/8/8/3QK2Q b - - 0 1", func(s int) bool { return s < -800 }},
		{"a centre knight beats a corner knight", "4k3/8/8/8/3N4/8/8/4K2n w - - 0 1",
			func(s int) bool { return s > 0 }},
		{"colours mirrored score the same for the side to move", "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", func(s int) bool {
			return s == evaluate(mustLoad(t, "4k3/4p3/8/8/8/8/8/4K3 b - - 0 1"))
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if score := evaluate(mustLoad(t, tc.fen)); !tc.want(score) {
				t.Fatalf("score %d", score)
			}
		})
	}
}

func TestOrderPutsCapturesOfValuablePiecesAndPromotionsFirst(t *testing.T) {
	moves := []Move{
		{Piece: 'n'},
		{Piece: 'p', Promotion: 'q'},
		{Piece: 'q', Captured: 'p'},
		{Piece: 'p', Captured: 'q'},
	}
	got := order(moves)
	wantOrder := []Move{
		{Piece: 'p', Captured: 'q'}, {Piece: 'p', Promotion: 'q'}, {Piece: 'q', Captured: 'p'}, {Piece: 'n'},
	}
	for i := range wantOrder {
		if got[i] != wantOrder[i] {
			t.Fatalf("position %d: got %+v want %+v", i, got[i], wantOrder[i])
		}
	}
}
