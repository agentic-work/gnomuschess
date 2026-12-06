use super::*;
use crate::chess::{START, Status};

const BACK_RANK_MATE: &str = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1";
/// Black's best move at depth 1 is Nxe4 when quiescence follows captures four plies deep, and another with two.
const QUIESCENCE_PROBE: &str = "rnbqkb1r/pp1ppppp/5n2/2p5/3PP3/1P6/P1P2PPP/RNBQKBNR b KQkq e3 0 3";
/// ports/SPEC.md: "quiescence (captures only, 4 plies)". Written out so the engine's constant cannot move both.
const SPEC_QUIESCENCE_PLIES: u32 = 4;

fn best(fen: &str, depth: u32) -> Option<String> {
    best_move(&mut Chess::new(fen).unwrap(), depth, |_| 0).map(|m| m.uci())
}

#[test]
fn finds_the_back_rank_mate_at_every_depth_whatever_the_tie_pick() {
    for depth in 1..=3 {
        for choice in 0..4 {
            let mut chess = Chess::new(BACK_RANK_MATE).unwrap();
            let m = best_move(&mut chess, depth, |_| choice).unwrap();
            assert_eq!(m.uci(), "a1a8", "depth {depth}, pick {choice}");
        }
    }
}

#[test]
fn takes_a_free_queen() {
    assert_eq!(best("4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1", 3).as_deref(), Some("e4d5"));
}

#[test]
fn prefers_promoting_to_a_queen() {
    assert_eq!(best("8/4P1k1/8/8/8/8/8/4K3 w - - 0 1", 1).as_deref(), Some("e7e8q"));
}

#[test]
fn a_winning_side_does_not_stalemate() {
    // Black's king on h8 has no move, so most quiet white moves (Ka2, Kb1, ...) are stalemate.
    let fen = "7k/8/6Q1/8/8/8/8/K7 w - - 0 1";
    let mut chess = Chess::new(fen).unwrap();
    let m = best_move(&mut chess, 2, |_| 0).unwrap();
    chess.make(&m);
    assert_ne!(chess.status(), Status::Stalemate, "{} stalemates", m.uci());
}

#[test]
fn returns_none_without_legal_moves() {
    assert_eq!(best("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", 2), None);
}

#[test]
fn depth_zero_searches_like_depth_one() {
    assert_eq!(best(BACK_RANK_MATE, 0).as_deref(), Some("a1a8"));
}

#[test]
fn pick_chooses_among_exactly_tied_moves() {
    // At depth 1 from the start, Nc3 and Nf3 share the best score.
    let mut chosen: Vec<String> = (0..4)
        .map(|choice| {
            best_move(&mut Chess::new(START).unwrap(), 1, |n| {
                assert_eq!(n, 2);
                choice
            })
            .unwrap()
            .uci()
        })
        .collect();
    chosen.sort();
    chosen.dedup();
    assert_eq!(chosen, ["b1c3", "g1f3"]);
}

#[test]
fn quiescence_follows_captures_four_plies_deep() {
    for choice in 0..4 {
        let mut chess = Chess::new(QUIESCENCE_PROBE).unwrap();
        assert_eq!(best_move(&mut chess, 1, |_| choice).unwrap().uci(), "f6e4", "pick {choice}");
    }
}

#[test]
fn quiescence_stops_at_its_ply_limit() {
    // White can win the queen, but with no plies left the static score stands.
    let mut chess = Chess::new("4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1").unwrap();
    let stand_pat = evaluate(&chess);
    assert_eq!(quiesce(&mut chess, -INFINITY, INFINITY, 0), stand_pat);
    assert!(quiesce(&mut chess, -INFINITY, INFINITY, 1) > stand_pat + value(Kind::Queen) / 2);
}

/// The numbers inside `name: [...]` or `name: {...}` in the reference engine's source.
fn reference_numbers(source: &str, name: &str) -> Vec<i32> {
    let start = source.find(name).expect("the reference declares the table") + name.len();
    let close = if source[start..].trim_start().starts_with('{') { '}' } else { ']' };
    let body = &source[start..start + source[start..].find(close).expect("the table is closed")];
    body.split(|c: char| !(c.is_ascii_digit() || c == '-'))
        .filter(|token| !token.is_empty() && token != &"-")
        .map(|token| token.parse().expect("a number"))
        .collect()
}

#[test]
fn values_and_tables_match_the_reference_engine() {
    let reference = include_str!("../../../../src/ai.js");
    let values = [Kind::Pawn, Kind::Knight, Kind::Bishop, Kind::Rook, Kind::Queen, Kind::King].map(value);
    assert_eq!(reference_numbers(reference, "const VAL ="), values);
    for (kind, letter) in [
        (Kind::Pawn, "p:"),
        (Kind::Knight, "n:"),
        (Kind::Bishop, "b:"),
        (Kind::Rook, "r:"),
        (Kind::Queen, "q:"),
        (Kind::King, "k:"),
    ] {
        let table_start = reference.find("const PST =").expect("the reference declares PST");
        let numbers = reference_numbers(&reference[table_start..], letter);
        assert_eq!(numbers, piece_square_table(kind), "{kind:?}");
    }
}

#[test]
fn evaluation_is_zero_at_the_start_and_flips_with_the_side_to_move() {
    assert_eq!(evaluate(&Chess::new(START).unwrap()), 0);
    let white_up = "4k3/8/8/8/8/8/8/Q3K3";
    let as_white = evaluate(&Chess::new(&format!("{white_up} w - - 0 1")).unwrap());
    let as_black = evaluate(&Chess::new(&format!("{white_up} b - - 0 1")).unwrap());
    assert!(as_white > 0, "a queen up: {as_white}");
    assert_eq!(as_black, -as_white);
}

#[test]
fn ordering_puts_the_most_valuable_victim_and_promotions_first() {
    let mut chess = Chess::new("3qk3/4P3/8/8/8/8/8/R2RK3 w - - 0 1").unwrap();
    let mut moves = chess.moves();
    order(&mut moves);
    let first: Vec<String> = moves.iter().take(5).map(Move::uci).collect();
    assert_eq!(first, ["e7d8q", "e7d8r", "e7d8b", "e7d8n", "d1d8"]);
}

#[test]
fn quiescence_sees_that_a_defended_pawn_is_poisoned() {
    // Rxd5 wins a pawn on the surface but loses the rook to exd5.
    assert_ne!(best("4k3/8/4p3/3p4/8/8/8/3RK3 w - - 0 1", 1).as_deref(), Some("d1d5"));
}

#[test]
fn evaluation_adds_material_and_square_bonuses() {
    // Qa1 is 900 - 20, the kings on e1 and e8 score 0: 880 from White's side.
    let white_up = "4k3/8/8/8/8/8/8/Q3K3";
    assert_eq!(evaluate(&Chess::new(&format!("{white_up} w - - 0 1")).unwrap()), 880);
    // Nf6 for Black mirrors f3 for White: 320 + 10.
    assert_eq!(evaluate(&Chess::new("4k3/8/5n2/8/8/8/8/4K3 b - - 0 1").unwrap()), 330);
}

#[test]
fn captures_are_ordered_most_valuable_victim_then_least_valuable_attacker() {
    let mut chess = Chess::new("k7/8/8/3q4/2P1Q3/8/7p/4K2R w - - 0 1").unwrap();
    let mut moves: Vec<Move> = chess.moves().into_iter().filter(|m| m.captured.is_some()).collect();
    order(&mut moves);
    let ucis: Vec<String> = moves.iter().map(Move::uci).collect();
    assert_eq!(ucis, ["c4d5", "e4d5", "h1h2"]);
    // The victim's value outweighs the attacker's: QxR (4100) before PxN (3100).
    let mut victim_first = Chess::new("k7/3r4/8/8/8/2n5/1P6/3QK3 w - - 0 1").unwrap();
    let mut moves: Vec<Move> = victim_first.moves().into_iter().filter(|m| m.captured.is_some()).collect();
    order(&mut moves);
    let ucis: Vec<String> = moves.iter().map(Move::uci).collect();
    assert_eq!(ucis, ["d1d7", "b2c3"]);
}

#[test]
fn quiescence_scores_a_free_capture_and_refuses_a_losing_one() {
    let mut free_queen = Chess::new("4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1").unwrap();
    let mut after = Chess::new("4k3/8/8/3P4/8/8/8/4K3 b - - 0 1").unwrap();
    assert_eq!(quiesce(&mut free_queen, -INFINITY, INFINITY, QUIESCENCE_PLIES), -evaluate(&after));
    assert_eq!(quiesce(&mut after, -INFINITY, INFINITY, QUIESCENCE_PLIES), evaluate(&after));
    let mut defended = Chess::new("4k3/8/4p3/3p4/8/8/8/3RK3 w - - 0 1").unwrap();
    let stand_pat = evaluate(&defended);
    assert_eq!(quiesce(&mut defended, -INFINITY, INFINITY, QUIESCENCE_PLIES), stand_pat);
}

#[test]
fn quiescence_fails_high_at_once_when_standing_pat_beats_beta() {
    let mut chess = Chess::new("4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1").unwrap();
    let stand_pat = evaluate(&chess);
    assert_eq!(quiesce(&mut chess, -INFINITY, stand_pat, QUIESCENCE_PLIES), stand_pat);
}

#[test]
fn mate_scores_count_the_plies_to_mate() {
    let mut chess = Chess::new(BACK_RANK_MATE).unwrap();
    assert_eq!(search(&mut chess, 1, -INFINITY, INFINITY, 0), MATE - 1);
    let mut mated = Chess::new("R5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 1 1").unwrap();
    assert_eq!(search(&mut mated, 3, -INFINITY, INFINITY, 4), 4 - MATE);
    let mut stalemate = Chess::new("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1").unwrap();
    assert_eq!(search(&mut stalemate, 2, -INFINITY, INFINITY, 0), 0);
}

// ---------- Alpha-beta against plain minimax ----------

/// Quiescence without pruning: the best of standing pat and every capture.
fn minimax_quiesce(chess: &mut Chess, plies_left: u32) -> i32 {
    let stand_pat = evaluate(chess);
    if plies_left == 0 {
        return stand_pat;
    }
    let captures: Vec<Move> = chess.moves().into_iter().filter(|m| m.captured.is_some()).collect();
    captures.iter().fold(stand_pat, |best, m| {
        chess.make(m);
        let score = -minimax_quiesce(chess, plies_left - 1);
        chess.unmake();
        best.max(score)
    })
}

/// Negamax without pruning, with the same leaves and mate scores as `search`.
fn minimax(chess: &mut Chess, depth: u32, ply: i32) -> i32 {
    let moves = chess.moves();
    if moves.is_empty() {
        return if chess.in_check() { ply - MATE } else { 0 };
    }
    if depth == 0 {
        return minimax_quiesce(chess, SPEC_QUIESCENCE_PLIES);
    }
    moves
        .iter()
        .map(|m| {
            chess.make(m);
            let score = -minimax(chess, depth - 1, ply + 1);
            chess.unmake();
            score
        })
        .max()
        .unwrap()
}

fn position_after(choices: &[usize]) -> Chess {
    let mut chess = Chess::new(START).unwrap();
    for &choice in choices {
        let moves = chess.moves();
        if moves.is_empty() {
            break;
        }
        chess.push(&moves[choice % moves.len()]);
    }
    chess
}

proptest::proptest! {
    #![proptest_config(proptest::test_runner::Config {
        cases: 24,
        rng_seed: proptest::test_runner::RngSeed::Fixed(0x656e_6769_6e65),
        ..proptest::test_runner::Config::default()
    })]

    #[test]
    fn alpha_beta_scores_equal_minimax_scores(
        choices in proptest::collection::vec(0..64usize, 0..24),
        depth in 1..=2u32,
    ) {
        let mut chess = position_after(&choices);
        let expected = minimax(&mut chess, depth, 0);
        proptest::prop_assert_eq!(search(&mut chess, depth, -INFINITY, INFINITY, 0), expected, "{}", chess.fen());
    }

    #[test]
    fn best_move_picks_exactly_among_the_minimax_best_moves(
        choices in proptest::collection::vec(0..64usize, 0..24),
        depth in 1..=2u32,
    ) {
        let mut chess = position_after(&choices);
        let moves = chess.moves();
        let scores: Vec<i32> = moves.iter().map(|m| {
            chess.make(m);
            let score = -minimax(&mut chess, depth - 1, 1);
            chess.unmake();
            score
        }).collect();
        let Some(&top) = scores.iter().max() else { return Ok(()) };
        let mut want: Vec<String> =
            moves.iter().zip(&scores).filter(|(_, s)| **s == top).map(|(m, _)| m.uci()).collect();
        let mut ties = 0;
        best_move(&mut chess, depth, |n| { ties = n; 0 });
        let mut got: Vec<String> = (0..ties).map(|k| best_move(&mut chess, depth, |_| k).unwrap().uci()).collect();
        want.sort();
        got.sort();
        proptest::prop_assert_eq!(got, want, "{}", chess.fen());
    }
}
