//! Negamax alpha-beta search with quiescence; scores are from the side to move's view.
//!
//! Piece values and piece-square tables equal `src/ai.js`, and the only randomness is the choice among
//! exact root ties (ports/SPEC.md).

use crate::chess::{Chess, Kind, Move};

const MATE: i32 = 100_000;
const INFINITY: i32 = 1_000_000;
/// Quiescence follows captures this many plies past the nominal depth.
const QUIESCENCE_PLIES: u32 = 4;
/// Move ordering: promotions are searched right after winning captures.
const PROMOTION_ORDER_BONUS: i32 = 800;
/// MVV-LVA: the victim's value outweighs the attacker's.
const VICTIM_WEIGHT: i32 = 10;

fn value(kind: Kind) -> i32 {
    match kind {
        Kind::Pawn => 100,
        Kind::Knight => 320,
        Kind::Bishop => 330,
        Kind::Rook => 500,
        Kind::Queen => 900,
        Kind::King => 0,
    }
}

// Piece-square tables from White's view, a8 first (row 0 = rank 8).
#[rustfmt::skip]
const PST_PAWN: [i32; 64] = [
      0,   0,   0,   0,   0,   0,   0,   0,
     50,  50,  50,  50,  50,  50,  50,  50,
     10,  10,  20,  30,  30,  20,  10,  10,
      5,   5,  10,  25,  25,  10,   5,   5,
      0,   0,   0,  20,  20,   0,   0,   0,
      5,  -5, -10,   0,   0, -10,  -5,   5,
      5,  10,  10, -20, -20,  10,  10,   5,
      0,   0,   0,   0,   0,   0,   0,   0,
];
#[rustfmt::skip]
const PST_KNIGHT: [i32; 64] = [
    -50, -40, -30, -30, -30, -30, -40, -50,
    -40, -20,   0,   0,   0,   0, -20, -40,
    -30,   0,  10,  15,  15,  10,   0, -30,
    -30,   5,  15,  20,  20,  15,   5, -30,
    -30,   0,  15,  20,  20,  15,   0, -30,
    -30,   5,  10,  15,  15,  10,   5, -30,
    -40, -20,   0,   5,   5,   0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50,
];
#[rustfmt::skip]
const PST_BISHOP: [i32; 64] = [
    -20, -10, -10, -10, -10, -10, -10, -20,
    -10,   0,   0,   0,   0,   0,   0, -10,
    -10,   0,   5,  10,  10,   5,   0, -10,
    -10,   5,   5,  10,  10,   5,   5, -10,
    -10,   0,  10,  10,  10,  10,   0, -10,
    -10,  10,  10,  10,  10,  10,  10, -10,
    -10,   5,   0,   0,   0,   0,   5, -10,
    -20, -10, -10, -10, -10, -10, -10, -20,
];
#[rustfmt::skip]
const PST_ROOK: [i32; 64] = [
      0,   0,   0,   0,   0,   0,   0,   0,
      5,  10,  10,  10,  10,  10,  10,   5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
      0,   0,   0,   5,   5,   0,   0,   0,
];
#[rustfmt::skip]
const PST_QUEEN: [i32; 64] = [
    -20, -10, -10,  -5,  -5, -10, -10, -20,
    -10,   0,   0,   0,   0,   0,   0, -10,
    -10,   0,   5,   5,   5,   5,   0, -10,
     -5,   0,   5,   5,   5,   5,   0,  -5,
      0,   0,   5,   5,   5,   5,   0,  -5,
    -10,   5,   5,   5,   5,   5,   0, -10,
    -10,   0,   5,   0,   0,   0,   0, -10,
    -20, -10, -10,  -5,  -5, -10, -10, -20,
];
#[rustfmt::skip]
const PST_KING: [i32; 64] = [
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20,
    -10, -20, -20, -20, -20, -20, -20, -10,
     20,  20,   0,   0,   0,   0,  20,  20,
     20,  30,  10,   0,   0,  10,  30,  20,
];

fn piece_square_table(kind: Kind) -> &'static [i32; 64] {
    match kind {
        Kind::Pawn => &PST_PAWN,
        Kind::Knight => &PST_KNIGHT,
        Kind::Bishop => &PST_BISHOP,
        Kind::Rook => &PST_ROOK,
        Kind::Queen => &PST_QUEEN,
        Kind::King => &PST_KING,
    }
}

/// Material plus piece-square bonuses, from the side to move's view.
fn evaluate(chess: &Chess) -> i32 {
    let white_view: i32 = chess
        .board()
        .iter()
        .enumerate()
        .filter_map(|(square, piece)| piece.map(|p| (square, p)))
        .map(|(square, piece)| {
            let (file, rank) = (square % 8, square / 8);
            let row = if piece.white { 7 - rank } else { rank };
            let score = value(piece.kind) + piece_square_table(piece.kind)[row * 8 + file];
            if piece.white { score } else { -score }
        })
        .sum();
    if chess.white_to_move() { white_view } else { -white_view }
}

/// Winning captures (MVV-LVA) and promotions first; the sort is stable, so generation order breaks ties.
fn order(moves: &mut [Move]) {
    let key = |m: &Move| {
        let capture = m.captured.map_or(0, |victim| value(victim) * VICTIM_WEIGHT - value(m.piece));
        capture + if m.promotion.is_some() { PROMOTION_ORDER_BONUS } else { 0 }
    };
    moves.sort_by_key(|m| std::cmp::Reverse(key(m)));
}

fn quiesce(chess: &mut Chess, mut alpha: i32, beta: i32, plies_left: u32) -> i32 {
    let stand_pat = evaluate(chess);
    if stand_pat >= beta || plies_left == 0 {
        return stand_pat;
    }
    alpha = alpha.max(stand_pat);
    let mut captures: Vec<Move> = chess.moves().into_iter().filter(|m| m.captured.is_some()).collect();
    order(&mut captures);
    for m in &captures {
        chess.make(m);
        let score = -quiesce(chess, -beta, -alpha, plies_left - 1);
        chess.unmake();
        if score >= beta {
            return score;
        }
        alpha = alpha.max(score);
    }
    alpha
}

fn search(chess: &mut Chess, depth: u32, mut alpha: i32, beta: i32, ply: i32) -> i32 {
    let mut moves = chess.moves();
    if moves.is_empty() {
        return if chess.in_check() { ply - MATE } else { 0 };
    }
    if depth == 0 {
        return quiesce(chess, alpha, beta, QUIESCENCE_PLIES);
    }
    order(&mut moves);
    let mut best = -INFINITY;
    for m in &moves {
        chess.make(m);
        let score = -search(chess, depth - 1, -beta, -alpha, ply + 1);
        chess.unmake();
        best = best.max(score);
        alpha = alpha.max(score);
        if alpha >= beta {
            break;
        }
    }
    best
}

/// The best move at `depth` (at least 1), or `None` when there is no legal move.
///
/// `pick(n)` chooses among the `n` moves with exactly the best score; indices wrap modulo `n`.
/// The root window `(-INFINITY, -(best - 1))` keeps a worse move's fail-low bound strictly below
/// `best`, so ties are real. Never add noise to scores: noise on a bound can lift a worse move above a mate.
pub fn best_move(chess: &mut Chess, depth: u32, mut pick: impl FnMut(usize) -> usize) -> Option<Move> {
    let mut moves = chess.moves();
    order(&mut moves);
    let (mut best, mut best_score) = (Vec::new(), -INFINITY);
    for m in &moves {
        chess.make(m);
        let score = -search(chess, depth.max(1) - 1, -INFINITY, -(best_score - 1), 1);
        chess.unmake();
        if score > best_score {
            best_score = score;
            best.clear();
        }
        if score == best_score {
            best.push(*m);
        }
    }
    (!best.is_empty()).then(|| best[pick(best.len()) % best.len()])
}

#[cfg(test)]
mod tests;
