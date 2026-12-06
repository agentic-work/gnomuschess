// Gnomus engine: negamax alpha-beta + 4-ply captures-only quiescence, MVV-LVA ordering,
// material + piece-square tables copied from src/ai.js. Scores are from the side to move's view.
// Must not break: --bestmove on the back-rank mate in ports/SPEC.md returns a1a8 at every depth.
package main

import "slices"

const (
	mateScore       = 100000
	infinity        = 1 << 30
	quiescencePlies = 4
	// promotionOrderBonus puts promotions next to the most valuable captures in the search order.
	promotionOrderBonus = 800
)

var pieceValue = [...]int{'p': 100, 'n': 320, 'b': 330, 'r': 500, 'q': 900, 'k': 0}

// Piece-square tables from white's view, a8 first (row 0 = rank 8).
var pieceSquare = [...][64]int{
	'p': {
		0, 0, 0, 0, 0, 0, 0, 0,
		50, 50, 50, 50, 50, 50, 50, 50,
		10, 10, 20, 30, 30, 20, 10, 10,
		5, 5, 10, 25, 25, 10, 5, 5,
		0, 0, 0, 20, 20, 0, 0, 0,
		5, -5, -10, 0, 0, -10, -5, 5,
		5, 10, 10, -20, -20, 10, 10, 5,
		0, 0, 0, 0, 0, 0, 0, 0,
	},
	'n': {
		-50, -40, -30, -30, -30, -30, -40, -50,
		-40, -20, 0, 0, 0, 0, -20, -40,
		-30, 0, 10, 15, 15, 10, 0, -30,
		-30, 5, 15, 20, 20, 15, 5, -30,
		-30, 0, 15, 20, 20, 15, 0, -30,
		-30, 5, 10, 15, 15, 10, 5, -30,
		-40, -20, 0, 5, 5, 0, -20, -40,
		-50, -40, -30, -30, -30, -30, -40, -50,
	},
	'b': {
		-20, -10, -10, -10, -10, -10, -10, -20,
		-10, 0, 0, 0, 0, 0, 0, -10,
		-10, 0, 5, 10, 10, 5, 0, -10,
		-10, 5, 5, 10, 10, 5, 5, -10,
		-10, 0, 10, 10, 10, 10, 0, -10,
		-10, 10, 10, 10, 10, 10, 10, -10,
		-10, 5, 0, 0, 0, 0, 5, -10,
		-20, -10, -10, -10, -10, -10, -10, -20,
	},
	'r': {
		0, 0, 0, 0, 0, 0, 0, 0,
		5, 10, 10, 10, 10, 10, 10, 5,
		-5, 0, 0, 0, 0, 0, 0, -5,
		-5, 0, 0, 0, 0, 0, 0, -5,
		-5, 0, 0, 0, 0, 0, 0, -5,
		-5, 0, 0, 0, 0, 0, 0, -5,
		-5, 0, 0, 0, 0, 0, 0, -5,
		0, 0, 0, 5, 5, 0, 0, 0,
	},
	'q': {
		-20, -10, -10, -5, -5, -10, -10, -20,
		-10, 0, 0, 0, 0, 0, 0, -10,
		-10, 0, 5, 5, 5, 5, 0, -10,
		-5, 0, 5, 5, 5, 5, 0, -5,
		0, 0, 5, 5, 5, 5, 0, -5,
		-10, 5, 5, 5, 5, 5, 0, -10,
		-10, 0, 5, 0, 0, 0, 0, -10,
		-20, -10, -10, -5, -5, -10, -10, -20,
	},
	'k': {
		-30, -40, -40, -50, -50, -40, -40, -30,
		-30, -40, -40, -50, -50, -40, -40, -30,
		-30, -40, -40, -50, -50, -40, -40, -30,
		-30, -40, -40, -50, -50, -40, -40, -30,
		-20, -30, -30, -40, -40, -30, -30, -20,
		-10, -20, -20, -20, -20, -20, -20, -10,
		20, 20, 0, 0, 0, 0, 20, 20,
		20, 30, 10, 0, 0, 10, 30, 20,
	},
}

// evaluate scores material and placement. Square s is table index s for black and s^56 (the same
// file, mirrored rank) for white, because the tables are written from white's side with a8 first.
func evaluate(c *Chess) int {
	score := 0
	for s, p := range c.Board {
		if p == 0 {
			continue
		}
		t := typeOf(p)
		if colorOf(p) == 'w' {
			score += pieceValue[t] + pieceSquare[t][s^56]
		} else {
			score -= pieceValue[t] + pieceSquare[t][s]
		}
	}
	if c.Turn == 'w' {
		return score
	}
	return -score
}

func orderKey(m Move) int {
	k := 0
	if m.Captured != 0 {
		k += pieceValue[m.Captured]*10 - pieceValue[m.Piece]
	}
	if m.Promotion != 0 {
		k += promotionOrderBonus
	}
	return k
}

// order sorts best-first by orderKey; the sort is stable so equal keys keep generation order.
func order(moves []Move) []Move {
	slices.SortStableFunc(moves, func(a, b Move) int { return orderKey(b) - orderKey(a) })
	return moves
}

func quiesce(c *Chess, alpha, beta, depth int) int {
	stand := evaluate(c)
	if stand >= beta || depth == 0 {
		return stand
	}
	alpha = max(alpha, stand)
	var captures []Move
	for _, m := range c.Moves() {
		if m.Captured != 0 {
			captures = append(captures, m)
		}
	}
	for _, m := range order(captures) {
		c.Make(m)
		score := -quiesce(c, -beta, -alpha, depth-1)
		c.Unmake()
		if score >= beta {
			return score
		}
		alpha = max(alpha, score)
	}
	return alpha
}

func search(c *Chess, depth, alpha, beta, ply int) int {
	moves := c.Moves()
	if len(moves) == 0 {
		if c.InCheck() {
			return -mateScore + ply
		}
		return 0
	}
	if depth == 0 {
		return quiesce(c, alpha, beta, quiescencePlies)
	}
	best := -infinity
	for _, m := range order(moves) {
		c.Make(m)
		score := -search(c, depth-1, -beta, -alpha, ply+1)
		c.Unmake()
		best = max(best, score)
		alpha = max(alpha, score)
		if alpha >= beta {
			break
		}
	}
	return best
}

// BestMove returns pick's choice among the moves with exactly the best score (pick(n) returns an index
// below n). Each root move is searched with the window (-inf, -(best-1)) so a worse move can only return
// a bound strictly below best; never add noise to scores, since noise on a bound can lift a worse move
// above a forced mate.
func BestMove(c *Chess, depth int, pick func(n int) int) (Move, bool) {
	var best []Move
	bestScore := -infinity
	for _, m := range order(c.Moves()) {
		c.Make(m)
		score := -search(c, depth-1, -infinity, -(bestScore - 1), 1)
		c.Unmake()
		if score > bestScore {
			best, bestScore = []Move{m}, score
		} else if score == bestScore {
			best = append(best, m)
		}
	}
	if len(best) == 0 {
		return Move{}, false
	}
	return best[pick(len(best))], true
}
