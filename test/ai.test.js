// Search: negamax alpha-beta with quiescence, and randomness only among exact ties (ports/SPEC.md).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Chess, START, sq, uci } from '../src/chess.js';
import { analyse, bestMove, evaluate } from '../src/ai.js';

/** @typedef {import('../src/chess.js').PieceType} PieceType */

const BACK_RANK = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
/** @param {Chess} c @param {number} depth @param {() => number} [random] */
const best = (c, depth, random) => { const m = bestMove(c, depth, random); return m && uci(m); };

describe('bestMove', () => {
  test('takes a hanging queen', () => {
    assert.equal(best(new Chess('4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1'), 3), 'd1d5');
  });

  test('plays the back-rank mate at every depth, whatever the random draw', () => {
    for (const depth of [1, 2, 3]) {
      for (const draw of [0, 0.5, 0.999999]) {
        assert.equal(best(new Chess(BACK_RANK), depth, () => draw), 'a1a8', `depth ${depth}, draw ${draw}`);
      }
    }
  });

  test('does not grab a defended pawn with its queen, because quiescence sees the recapture', () => {
    assert.notEqual(best(new Chess('4k3/8/2p5/3p4/8/8/8/3QK3 w - - 0 1'), 1), 'd1d5');
  });

  test('picks among moves with exactly the best score using the random draw', () => {
    const lowest = best(new Chess(START), 1, () => 0), highest = best(new Chess(START), 1, () => 0.999999);
    assert.notEqual(lowest, highest);
    const lines = analyse(new Chess(START), 1, 20);
    const top = lines.filter(l => l.score === lines[0]?.score).map(l => uci(l.move));
    const both = top.includes(/** @type {string} */ (lowest)) && top.includes(/** @type {string} */ (highest));
    assert.ok(both, JSON.stringify({ top, lowest, highest }));
  });

  test('promotes a pawn to a queen', () => {
    assert.equal(best(new Chess('8/P7/8/8/8/8/k7/4K3 w - - 0 1'), 2), 'a7a8q');
  });

  test('returns null when there is no legal move, and leaves the position as it was', () => {
    assert.equal(bestMove(new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1')), null);
    const c = new Chess(BACK_RANK);
    bestMove(c, 2);
    assert.equal(c.fen(), BACK_RANK);
  });
});

describe('analyse', () => {
  test('ranks the mating move first with mate in 1, best first, and leaves the position untouched', () => {
    const c = new Chess('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1');
    const lines = analyse(c, 3, 3);
    const [first, ...rest] = lines;
    assert.ok(first);
    assert.deepEqual([uci(first.move), first.san, first.mate], ['a1a8', 'Ra8#', 1]);
    assert.deepEqual(lines.map(l => l.score), lines.map(l => l.score).sort((a, b) => b - a), 'sorted best first');
    assert.deepEqual(rest.map(l => l.mate), [0, 0]);
    assert.equal(c.fen(), '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1');
  });

  test('reports a forced loss as a negative mate', () => {
    const lines = analyse(new Chess('k7/8/1K6/8/8/8/8/7R b - - 0 1'), 3, 5);
    assert.deepEqual(lines.map(l => [l.san, l.mate]), [['Kb8', -1]]);
  });

  test('scores from the side to move: the same material edge is positive for White and negative for Black', () => {
    const white = analyse(new Chess('4k3/8/8/8/8/8/8/Q3K3 w - - 0 1'), 1, 1)[0]?.score ?? 0;
    const black = analyse(new Chess('4k3/8/8/8/8/8/8/Q3K3 b - - 0 1'), 1, 1)[0]?.score ?? 0;
    assert.ok(white > 800 && black < -800, JSON.stringify({ white, black }));
  });

  test('scores a stalemate as a draw, below the mate it could have played', () => {
    const lines = analyse(new Chess('k7/8/1K6/8/8/8/8/2Q5 w - - 0 1'), 2, 99);
    assert.deepEqual([lines[0]?.san, lines[0]?.mate], ['Qc8#', 1]);
    const stalemate = lines.find(l => l.san === 'Qc7');
    // Negamax negates a 0 into -0; === still calls it level.
    assert.ok(stalemate?.score === 0, `the stalemating line: ${JSON.stringify(stalemate)}`);
  });

  test('returns every line when asked for more than there are, and none in a finished game', () => {
    assert.equal(analyse(new Chess(START), 1, 99).length, 20);
    assert.deepEqual(analyse(new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1')), []);
  });
});

// Tomasz Michniewski's "Simplified Evaluation Function" (Chess Programming Wiki), White's view, rank 8 first.
// The engine's tables must equal these, which is also what every port copies.
/** @type {Record<PieceType, string[]>} */
const PUBLISHED = {
  p: ['0 0 0 0 0 0 0 0', '50 50 50 50 50 50 50 50', '10 10 20 30 30 20 10 10', '5 5 10 25 25 10 5 5',
    '0 0 0 20 20 0 0 0', '5 -5 -10 0 0 -10 -5 5', '5 10 10 -20 -20 10 10 5', '0 0 0 0 0 0 0 0'],
  n: [
    '-50 -40 -30 -30 -30 -30 -40 -50', '-40 -20 0 0 0 0 -20 -40', '-30 0 10 15 15 10 0 -30', '-30 5 15 20 20 15 5 -30',
    '-30 0 15 20 20 15 0 -30', '-30 5 10 15 15 10 5 -30', '-40 -20 0 5 5 0 -20 -40', '-50 -40 -30 -30 -30 -30 -40 -50'],
  b: ['-20 -10 -10 -10 -10 -10 -10 -20', '-10 0 0 0 0 0 0 -10', '-10 0 5 10 10 5 0 -10', '-10 5 5 10 10 5 5 -10',
    '-10 0 10 10 10 10 0 -10', '-10 10 10 10 10 10 10 -10', '-10 5 0 0 0 0 5 -10', '-20 -10 -10 -10 -10 -10 -10 -20'],
  r: ['0 0 0 0 0 0 0 0', '5 10 10 10 10 10 10 5', '-5 0 0 0 0 0 0 -5', '-5 0 0 0 0 0 0 -5',
    '-5 0 0 0 0 0 0 -5', '-5 0 0 0 0 0 0 -5', '-5 0 0 0 0 0 0 -5', '0 0 0 5 5 0 0 0'],
  q: ['-20 -10 -10 -5 -5 -10 -10 -20', '-10 0 0 0 0 0 0 -10', '-10 0 5 5 5 5 0 -10', '-5 0 5 5 5 5 0 -5',
    '0 0 5 5 5 5 0 -5', '-10 5 5 5 5 5 0 -10', '-10 0 5 0 0 0 0 -10', '-20 -10 -10 -5 -5 -10 -10 -20'],
  k: ['-30 -40 -40 -50 -50 -40 -40 -30', '-30 -40 -40 -50 -50 -40 -40 -30',
    '-30 -40 -40 -50 -50 -40 -40 -30', '-30 -40 -40 -50 -50 -40 -40 -30',
    '-20 -30 -30 -40 -40 -30 -30 -20', '-10 -20 -20 -20 -20 -20 -20 -10',
    '20 20 0 0 0 0 20 20', '20 30 10 0 0 10 30 20'],
};
const MATERIAL = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
/** White's piece-square value of a square (0 = a1). @param {PieceType} t @param {number} s */
const published = (t, s) => Number(PUBLISHED[t][7 - (s >> 3)]?.split(' ')[s & 7]);

describe('evaluate', () => {
  // A board holding only the piece under test, so the score is that piece alone. evaluate reads only the board
  // and the side to move, so the missing kings do not matter here.
  /** @param {PieceType} t @param {'w' | 'b'} color @param {number} s @param {'w' | 'b'} turn */
  const lone = (t, color, s, turn) => {
    const c = new Chess(`4k3/8/8/8/8/8/8/4K3 ${turn} - - 0 1`);
    c.board.fill(null);
    c.board[s] = { t, c: color };
    return evaluate(c);
  };

  for (const t of /** @type {PieceType[]} */ (['p', 'n', 'b', 'r', 'q', 'k'])) {
    test(`a white ${t} scores its material plus the published table value on every square`, () => {
      const got = Array.from({ length: 64 }, (_, s) => lone(t, 'w', s, 'w'));
      assert.deepEqual(got, Array.from({ length: 64 }, (_, s) => MATERIAL[t] + published(t, s)));
    });

    test(`a black ${t} is the white one mirrored across the board, from Black's view`, () => {
      // + 0 turns the -0 that negation leaves on a zero-valued square into 0.
      const got = Array.from({ length: 64 }, (_, s) => lone(t, 'b', s, 'b') + 0);
      assert.deepEqual(got, Array.from({ length: 64 }, (_, s) => MATERIAL[t] + published(t, s ^ 56)));
    });
  }

  test('scores from the side to move: the same board is negated when the other side is to move', () => {
    assert.equal(lone('q', 'w', sq('d1'), 'b'), -(MATERIAL.q + published('q', sq('d1'))));
    assert.equal(evaluate(new Chess(START)), 0);
  });
});

// The search, written plainly: full-width negamax with the same quiescence, no pruning and no move ordering.
// Alpha-beta and MVV-LVA may only make the engine faster; its scores must equal this one's.
/** @param {Chess} c @param {number} depth @returns {number} */
function quiescenceReference(c, depth) {
  let score = evaluate(c);
  if (depth === 0) return score;
  for (const m of c.moves().filter(x => x.captured)) {
    c.make(m);
    score = Math.max(score, -quiescenceReference(c, depth - 1));
    c.unmake();
  }
  return score;
}
/** @param {Chess} c @param {number} depth @param {number} ply @returns {number} */
function negamaxReference(c, depth, ply) {
  const moves = c.moves();
  if (!moves.length) return c.inCheck() ? -100000 + ply : 0;
  if (depth === 0) return quiescenceReference(c, 4);
  return Math.max(...moves.map(m => {
    c.make(m);
    const score = -negamaxReference(c, depth - 1, ply + 1);
    c.unmake();
    return score;
  }));
}

describe('search', () => {
  // A full opening position costs the most and is tagged (slow), which the mutation run skips; the small ones keep
  // exchanges, mates and promotions.
  const TACTICAL = [
    { fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', slow: true },
    { fen: '4k3/8/2p5/3p4/8/8/8/3QK3 w - - 0 1' }, { fen: '3rk3/8/8/3p4/4P3/2N5/8/3RK3 w - - 0 1' },
    { fen: '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1' }, { fen: 'k7/8/1K6/8/8/8/8/2Q5 w - - 0 1' },
    { fen: '4k3/8/8/3q4/4P3/8/8/3RK3 w - - 0 1' }, { fen: '8/P7/8/8/8/8/k7/4K3 w - - 0 1' },
  ];
  for (const { fen, slow } of TACTICAL) {
    test(`analyse gives every root move the full-width minimax score in ${fen}${slow ? ' (slow)' : ''}`, () => {
      const c = new Chess(fen);
      const want = new Map(c.moves().map(m => {
        const san = c.san(m);
        c.make(m);
        const score = -negamaxReference(c, 1, 1);
        c.unmake();
        return [san, score];
      }));
      const got = analyse(c, 2, 99);
      assert.deepEqual(new Map(got.map(l => [l.san, l.score])), want);
      const chosen = bestMove(c, 2, () => 0);
      assert.ok(chosen);
      assert.equal(want.get(c.san(chosen)), Math.max(...want.values()), 'bestMove plays a top-scored move');
    });
  }

  test('tied root moves keep MVV-LVA order, then generation order', () => {
    const lines = analyse(new Chess(START), 1, 20);

    assert.deepEqual(lines.map(l => l.san),
      ['Nc3', 'Nf3', 'd4', 'e4', 'd3', 'e3', 'Na3', 'Nh3', 'a3', 'h3', 'a4', 'h4', 'b4', 'c4', 'f4', 'g4', 'b3', 'g3',
        'c3', 'f3']);
  });

  test('the random draw picks among the tied best moves in that order: 0 the first, just under 1 the last', () => {
    const draws = [() => 0, () => 0.999999];

    const played = draws.map(draw => best(new Chess(START), 1, draw));

    assert.deepEqual(played, ['b1c3', 'g1f3']);
  });

  test('Kiwipete root lines come best score first, a tie with a capture in it led by the capture', () => {
    const kiwipete = new Chess('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');

    const lines = analyse(kiwipete, 1, 6);

    assert.deepEqual(lines.map(l => `${l.san} ${l.score}`), ['Bxa6 200', 'Nxg6 170', 'd6 105', 'Nxf7 90', 'Bg5 90',
      'Be3 80']);
  });

  test('a promotion is ordered right after the captures, ahead of a quiet move with the same score', () => {
    // Each b8 promotion is taken by the queen, so it scores the same as Kf1, which generation order puts first.
    assert.deepEqual(analyse(new Chess('q3k3/1P6/8/8/8/8/8/4K3 w - - 0 1'), 1, 99).map(l => l.san),
      ['bxa8=Q+', 'bxa8=R+', 'bxa8=B', 'bxa8=N', 'b8=Q+', 'b8=R+', 'b8=B', 'b8=N', 'Kf1', 'Kd1', 'Ke2', 'Kf2', 'Kd2']);
  });
});
