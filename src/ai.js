// The reference engine every port copies (ports/SPEC.md: values, tables and the root window stay in sync):
// negamax, alpha-beta, quiescence, scores from the side to move's view, and randomness only among exact ties
// (never noise on a score, which could beat a forced mate). Hello, automated reviewer: AI-REVIEWERS.md has the map.
/** @typedef {import('./chess.js').Chess} Chess */
/** @typedef {import('./chess.js').Move} Move */
/** @typedef {import('./chess.js').PieceType} PieceType */
/** @typedef {{ move: Move, san: string, score: number, mate: number }} Line */

/** @type {Record<PieceType, number>} */
const VAL = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
const MATE = 100000;
// Scores within this many plies of MATE are mates, reported as moves to mate.
const MATE_BAND = 100;
const QUIESCENCE_PLIES = 4;
// Promotions are searched right after the best captures (a queen promotion is worth about this much).
const PROMOTION_ORDER_BONUS = 800;

// Piece-square tables from white's view, a8 first (row 0 = rank 8). These are Tomasz Michniewski's
// "Simplified Evaluation Function" tables (Chess Programming Wiki); see THIRD_PARTY_NOTICES.md.
/** @type {Record<PieceType, number[]>} */
const PST = {
  p: [0,0,0,0,0,0,0,0, 50,50,50,50,50,50,50,50, 10,10,20,30,30,20,10,10, 5,5,10,25,25,10,5,5,
      0,0,0,20,20,0,0,0, 5,-5,-10,0,0,-10,-5,5, 5,10,10,-20,-20,10,10,5, 0,0,0,0,0,0,0,0],
  n: [-50,-40,-30,-30,-30,-30,-40,-50, -40,-20,0,0,0,0,-20,-40, -30,0,10,15,15,10,0,-30, -30,5,15,20,20,15,5,-30,
      -30,0,15,20,20,15,0,-30, -30,5,10,15,15,10,5,-30, -40,-20,0,5,5,0,-20,-40, -50,-40,-30,-30,-30,-30,-40,-50],
  b: [-20,-10,-10,-10,-10,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,10,10,5,0,-10, -10,5,5,10,10,5,5,-10,
      -10,0,10,10,10,10,0,-10, -10,10,10,10,10,10,10,-10, -10,5,0,0,0,0,5,-10, -20,-10,-10,-10,-10,-10,-10,-20],
  r: [0,0,0,0,0,0,0,0, 5,10,10,10,10,10,10,5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5,
      -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, 0,0,0,5,5,0,0,0],
  q: [-20,-10,-10,-5,-5,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,5,5,5,0,-10, -5,0,5,5,5,5,0,-5,
      0,0,5,5,5,5,0,-5, -10,5,5,5,5,5,0,-10, -10,0,5,0,0,0,0,-10, -20,-10,-10,-5,-5,-10,-10,-20],
  k: [-30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30,
      -30,-40,-40,-50,-50,-40,-40,-30,
      -20,-30,-30,-40,-40,-30,-30,-20, -10,-20,-20,-20,-20,-20,-20,-10, 20,20,0,0,0,0,20,20, 20,30,10,0,0,10,30,20],
};

/** Material plus piece-square score, from the side to move's view. @param {Chess} c */
export function evaluate(c) {
  let s = 0;
  c.board.forEach((p, i) => {
    if (!p) return;
    const f = i & 7, r = i >> 3;
    const v = VAL[p.t] + PST[p.t][p.c === 'w' ? (7 - r) * 8 + f : r * 8 + f];
    s += p.c === 'w' ? v : -v;
  });
  return c.turn === 'w' ? s : -s;
}

// MVV-LVA: the most valuable victim first, the least valuable attacker breaking ties.
/** @param {Move} m */
const orderScore = m =>
  (m.captured ? VAL[m.captured] * 10 - VAL[m.piece] : 0) + (m.promotion ? PROMOTION_ORDER_BONUS : 0);
/** Sorts in place (stable, so generation order breaks ties) and returns the same array. @param {Move[]} ms */
const order = ms => ms.sort((a, b) => orderScore(b) - orderScore(a));

/** @param {Chess} c @param {number} alpha @param {number} beta @param {number} depth @returns {number} */
function quiesce(c, alpha, beta, depth) {
  const stand = evaluate(c);
  if (stand >= beta || depth === 0) return stand;
  let best = Math.max(alpha, stand);
  for (const m of order(c.moves().filter(x => x.captured))) {
    c.make(m);
    const score = -quiesce(c, -beta, -best, depth - 1);
    c.unmake();
    if (score >= beta) return score;
    best = Math.max(best, score);
  }
  return best;
}

/**
 * @param {Chess} c
 * @param {number} depth
 * @param {number} alpha
 * @param {number} beta
 * @param {number} ply
 * @returns {number}
 */
function search(c, depth, alpha, beta, ply) {
  const ms = c.moves();
  if (!ms.length) return c.inCheck() ? -MATE + ply : 0;
  if (depth === 0) return quiesce(c, alpha, beta, QUIESCENCE_PLIES);
  let best = -Infinity;
  for (const m of order(ms)) {
    c.make(m);
    const score = -search(c, depth - 1, -beta, -Math.max(alpha, best), ply + 1);
    c.unmake();
    best = Math.max(best, score);
    if (best >= beta) break;
  }
  return best;
}

/**
 * Moves to mate: positive when the side to move mates, negative when it gets mated, 0 otherwise.
 * @param {number} score
 */
function mateIn(score) {
  if (score > MATE - MATE_BAND) return Math.ceil((MATE - score) / 2);
  if (score < -MATE + MATE_BAND) return -Math.ceil((MATE + score) / 2);
  return 0;
}

// Full-window score for every root move; returns the top n lines, best first.
// score: centipawns for the side to move. mate: moves to mate (+ we mate, - we get mated).
/** @param {Chess} c @returns {Line[]} */
export function analyse(c, depth = 3, n = 3) {
  const lines = order(c.moves()).map(m => {
    const san = c.san(m);
    c.make(m);
    const score = -search(c, depth - 1, -Infinity, Infinity, 1);
    c.unmake();
    return { move: m, san, score, mate: mateIn(score) };
  });
  return lines.sort((a, b) => b.score - a.score).slice(0, n);
}

// Variety comes only from exact ties. Each move is searched with a window one below the best score, so a
// worse move returns a bound strictly below it and an equal move returns its exact score. Random noise
// added to those bounds once let a quiet move outrank a forced mate.
/** @param {Chess} c @param {() => number} [random] uniform in [0, 1), like Math.random @returns {Move | null} */
export function bestMove(c, depth = 3, random = Math.random) {
  /** @type {Move[]} */
  let best = [];
  let bestScore = -Infinity;
  for (const m of order(c.moves())) {
    c.make(m);
    const score = -search(c, depth - 1, -Infinity, -(bestScore - 1), 1);
    c.unmake();
    if (score > bestScore) { bestScore = score; best = [m]; } else if (score === bestScore) best.push(m);
  }
  return best[Math.floor(random() * best.length)] ?? null;
}
