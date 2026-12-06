use super::*;
use proptest::prelude::*;
use proptest::test_runner::{Config, RngSeed};

const KIWIPETE: &str = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1";
const POSITION_3: &str = "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1";
const POSITION_4: &str = "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1";
const POSITION_5: &str = "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8";
const POSITION_6: &str = "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10";
const CASTLING: &str = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";

fn chess(fen: &str) -> Chess {
    Chess::new(fen).unwrap()
}

fn sans(chess: &mut Chess) -> Vec<String> {
    let moves = chess.moves();
    moves.iter().map(|m| chess.san(m)).collect()
}

fn play(chess: &mut Chess, ucis: &[&str]) {
    for uci in ucis {
        let m = chess.find_move(uci).expect("a legal move");
        chess.push(&m);
    }
}

fn uci_of(chess: &mut Chess, text: &str) -> Option<String> {
    chess.find_move(text).map(|m| m.uci())
}

// ---------- FEN ----------

/// ports/fen-cases.txt: the strict FEN cases every port and the conformance gate share.
const FEN_CASES: &str = include_str!("../../../fen-cases.txt");

/// `(accept, reason, fen)` for each `verdict | reason | FEN` line.
fn fen_cases() -> Vec<(bool, &'static str, String)> {
    FEN_CASES
        .lines()
        .filter(|line| !line.trim().is_empty() && !line.starts_with('#'))
        .map(|line| match *line.split(" | ").collect::<Vec<_>>().as_slice() {
            ["accept", reason, fen] => (true, reason, unescape_fen(fen)),
            ["refuse", reason, fen] => (false, reason, unescape_fen(fen)),
            _ => panic!("not a FEN case: {line}"),
        })
        .collect()
}

/// fen-cases.txt writes a character it must not hold as itself (a tab, a no-break space, a space at the end of a
/// line) as `\u{hex}`.
fn unescape_fen(fen: &str) -> String {
    let mut out = String::new();
    let mut rest = fen;
    while let Some(start) = rest.find("\\u{") {
        out.push_str(&rest[..start]);
        let escape = &rest[start + "\\u{".len()..];
        let end = escape.find('}').expect("an escape ends with }");
        let code = u32::from_str_radix(&escape[..end], 16).expect("an escape holds hex digits");
        out.push(char::from_u32(code).expect("an escape names a character"));
        rest = &escape[end + 1..];
    }
    out + rest
}

#[test]
fn strict_fen_follows_every_shared_case() {
    for (accept, reason, fen) in fen_cases() {
        assert_eq!(valid_fen(&fen), accept, "{reason}: {fen:?}");
    }
}

#[test]
fn strict_fen_rejects_what_the_placement_and_counter_parsers_catch_themselves() {
    for (fen, why) in [
        ("", "empty"),
        ("4k3/8/8/8/8/8/8/8/4K3 w - - 0 1", "nine ranks"),
        ("4k3/8/8/8/8/8/8/K7k w - - 0 1", "piece past the h-file"),
        ("4k3/8/8/8/8/8/8/4K30 w - - 0 1", "digit 0"),
        ("4k3/8/8/8/8/8/8/4K39 w - - 0 1", "digit 9"),
        ("4k3/8/8/8/8/8/8/4K3 w - - x 1", "half-move counter"),
    ] {
        assert!(!valid_fen(fen), "{why}: {fen}");
    }
}

#[test]
fn bad_fen_error_names_the_fen() {
    let error = Chess::new("e4").err().unwrap();
    assert_eq!(error.to_string(), "bad FEN: e4");
}

#[test]
fn fen_round_trips_and_fills_missing_counters() {
    for fen in [START, KIWIPETE, POSITION_3, POSITION_4, POSITION_5, POSITION_6] {
        assert_eq!(chess(fen).fen(), fen);
    }
    assert_eq!(chess("4k3/8/8/8/4P3/8/8/4K3 b - e3").fen(), "4k3/8/8/8/4P3/8/8/4K3 b - e3 0 1");
}

#[test]
fn board_and_side_to_move_are_exposed() {
    let start = chess(START);
    assert_eq!(start.board()[4], Some(Piece { kind: Kind::King, white: true }));
    assert_eq!(start.board()[59], Some(Piece { kind: Kind::Queen, white: false }));
    assert!(start.white_to_move());
    assert!(!chess("4k3/8/8/8/8/8/8/4K3 b - - 0 1").white_to_move());
}

#[test]
fn piece_letters_follow_fen_case() {
    let letters: String = [Kind::Pawn, Kind::Knight, Kind::Bishop, Kind::Rook, Kind::Queen, Kind::King]
        .into_iter()
        .flat_map(|kind| [Piece { kind, white: true }.letter(), Piece { kind, white: false }.letter()])
        .collect();
    assert_eq!(letters, "PpNnBbRrQqKk");
}

#[test]
fn squares_have_algebraic_names() {
    for (square, name) in [(0, "a1"), (7, "h1"), (28, "e4"), (56, "a8"), (63, "h8")] {
        assert_eq!(square_name(square), name);
        assert_eq!(parse_square(name), Some(square));
    }
    for name in ["", "e", "e44", "i1", "a9", "a0", "E4"] {
        assert_eq!(parse_square(name), None, "{name}");
    }
}

// ---------- Perft (the ports/SPEC.md table, plus Chess Programming Wiki position 6) ----------

fn assert_perft(fen: &str, counts: &[u64]) {
    let mut position = chess(fen);
    for (depth, &nodes) in (1..).zip(counts) {
        assert_eq!(perft(&mut position, depth), nodes, "{fen} depth {depth}");
    }
    assert_eq!(position.fen(), fen, "make/unmake restores the position");
}

#[test]
fn perft_start_position() {
    assert_perft(START, &[20, 400, 8902, 197_281]);
}

#[test]
fn perft_kiwipete() {
    assert_perft(KIWIPETE, &[48, 2039, 97_862]);
}

#[test]
fn perft_position_3_en_passant_and_pins() {
    assert_perft(POSITION_3, &[14, 191, 2812, 43_238]);
}

#[test]
fn perft_position_4_castling_and_promotions() {
    assert_perft(POSITION_4, &[6, 264, 9467]);
}

#[test]
fn perft_position_5() {
    assert_perft(POSITION_5, &[44, 1486, 62_379]);
}

#[test]
fn perft_position_6() {
    assert_perft(POSITION_6, &[46, 2079, 89_890]);
}

#[test]
fn perft_depth_zero_is_one_node() {
    assert_eq!(perft(&mut chess(START), 0), 1);
}

#[test]
#[ignore = "release-only tier: too slow in a debug build; ci.yml runs it with --release -- --ignored"]
fn perft_deep() {
    for (fen, depth, nodes) in [
        (START, 5, 4_865_609),
        (KIWIPETE, 4, 4_085_603),
        (POSITION_3, 5, 674_624),
        (POSITION_4, 4, 422_333),
        (POSITION_5, 4, 2_103_487),
        (POSITION_6, 4, 3_894_594),
    ] {
        assert_eq!(perft(&mut chess(fen), depth), nodes, "{fen} depth {depth}");
    }
}

// ---------- Special moves ----------

#[test]
fn double_push_sets_the_en_passant_square_and_en_passant_removes_the_pawn() {
    let mut game = chess(START);
    play(&mut game, &["e2e4"]);
    assert_eq!(game.fen(), "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1");
    play(&mut game, &["a7a6", "e4e5", "d7d5"]);
    let capture = game.find_move("e5d6").unwrap();
    assert_eq!((capture.special, capture.captured), (Special::EnPassant, Some(Kind::Pawn)));
    assert_eq!(game.san(&capture), "exd6");
    game.push(&capture);
    assert_eq!(game.fen(), "rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 3");
    game.pop();
    assert_eq!(game.fen(), "rnbqkbnr/1pp1pppp/p7/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3");
}

#[test]
fn en_passant_needs_the_marked_square() {
    let mut unmarked = chess("4k3/8/8/3pP3/8/8/8/4K3 w - - 0 1");
    assert_eq!(uci_of(&mut unmarked, "e5d6"), None);
}

#[test]
fn castling_moves_the_rook_and_unmake_puts_it_back() {
    for (uci, after) in [("e1g1", "r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1"), ("e1c1", "r3k2r/8/8/8/8/8/8/2KR3R b kq - 1 1")]
    {
        let mut game = chess(CASTLING);
        play(&mut game, &[uci]);
        assert_eq!(game.fen(), after);
        game.pop();
        assert_eq!(game.fen(), CASTLING);
    }
    let mut black = chess("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1");
    play(&mut black, &["e8c8"]);
    assert_eq!(black.fen(), "2kr3r/8/8/8/8/8/8/R3K2R w KQ - 1 2");
}

#[test]
fn castling_needs_rights_empty_squares_its_rook_and_a_safe_king_path() {
    for (fen, why) in [
        ("r3k2r/8/8/8/8/8/8/R3K2R w - - 0 1", "no rights"),
        ("r3k2r/8/8/8/8/8/8/RN2K1NR w KQ - 0 1", "pieces in the way"),
        ("r3k2r/8/8/8/8/8/8/4K3 w KQ - 0 1", "no rooks"),
        ("r3k2r/8/8/8/8/8/8/B3K2B w KQ - 0 1", "bishops in the rook corners"),
        ("r3k2r/8/8/8/8/8/2r2r2/R3K2R w KQ - 0 1", "f1 and d1 attacked"),
        ("r3k2r/8/8/8/8/8/4r3/R3K2R w KQ - 0 1", "in check"),
    ] {
        let castles: Vec<String> = sans(&mut chess(fen)).into_iter().filter(|s| s.starts_with("O-O")).collect();
        assert!(castles.is_empty(), "{why}: {castles:?}");
    }
}

#[test]
fn castling_letters_may_repeat_and_come_back_once_in_fen_order() {
    assert_eq!(chess("r3k2r/8/8/8/8/8/8/R3K2R w qKK - 0 1").fen(), "r3k2r/8/8/8/8/8/8/R3K2R w Kq - 0 1");
}

#[test]
fn moving_or_losing_a_king_or_rook_drops_castling_rights() {
    for (moves, rights) in [
        (&["e1e2"][..], "kq"),
        (&["a1a2"], "Kkq"),
        (&["h1h2"], "Qkq"),
        (&["a1a8"], "Kk"),
        (&["h1h8"], "Qq"),
        (&["a1b1", "e8d8"], "K"),
    ] {
        let mut game = chess(CASTLING);
        play(&mut game, moves);
        assert_eq!(game.fen().split(' ').nth(2), Some(rights), "{moves:?}");
    }
}

#[test]
fn promotion_offers_four_pieces_queen_first() {
    let mut game = chess("8/4P1k1/8/8/8/8/8/4K3 w - - 0 1");
    let promotions: Vec<String> = game.moves().iter().filter(|m| m.promotion.is_some()).map(Move::uci).collect();
    assert_eq!(promotions, ["e7e8q", "e7e8r", "e7e8b", "e7e8n"]);
    play(&mut game, &["e7e8n"]);
    assert_eq!(game.fen(), "4N3/6k1/8/8/8/8/8/4K3 b - - 0 1");
    game.pop();
    assert_eq!(game.board()[52], Some(Piece { kind: Kind::Pawn, white: true }));
}

#[test]
fn pinned_pieces_and_kings_cannot_expose_their_king() {
    let mut pinned = chess("4k3/4r3/8/8/8/8/4N3/4K3 w - - 0 1");
    assert!(pinned.moves().iter().all(|m| m.piece != Kind::Knight));
    let mut king = chess("4k3/8/8/8/8/8/3r4/4K3 w - - 0 1");
    let escapes: Vec<String> = king.moves().iter().map(Move::uci).collect();
    assert_eq!(escapes, ["e1f1", "e1d2"]);
}

#[test]
fn halfmove_clock_resets_on_pawn_moves_and_captures_and_fullmove_counts_black_moves() {
    let mut game = chess("4k3/8/8/3p4/8/8/4P3/R3K3 w - - 7 9");
    play(&mut game, &["a1a2"]);
    assert_eq!(game.fen(), "4k3/8/8/3p4/8/8/R3P3/4K3 b - - 8 9");
    play(&mut game, &["d5d4"]);
    assert_eq!(game.fen(), "4k3/8/8/8/3p4/8/R3P3/4K3 w - - 0 10");
    play(&mut game, &["a2a8", "e8d7", "a8a4", "d7d6", "a4d4"]);
    assert!(game.fen().ends_with(" 0 12"), "{}", game.fen());
}

// ---------- SAN and move input ----------

#[test]
fn san_names_castling_captures_promotions_and_checks() {
    let all = sans(&mut chess(CASTLING));
    for want in ["O-O", "O-O-O", "Rxa8+", "Rxh8+", "Kd2"] {
        assert!(all.contains(&want.to_string()), "{want} in {all:?}");
    }
    let promotion = sans(&mut chess("3r3k/4P3/8/8/8/8/8/4K3 w - - 0 1"));
    for want in ["e8=Q+", "exd8=N", "exd8=Q+"] {
        assert!(promotion.contains(&want.to_string()), "{want} in {promotion:?}");
    }
}

#[test]
fn san_marks_mate_with_a_hash() {
    let mut game = chess("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1");
    let mate = game.find_move("a1a8").unwrap();
    assert_eq!(game.san(&mate), "Ra8#");
}

#[test]
fn san_disambiguates_by_file_then_rank_then_square() {
    for (fen, want) in [
        ("4k3/8/8/8/8/8/4K3/R6R w - - 0 1", &["Rad1", "Rhd1"][..]),
        ("4k3/8/8/R7/8/8/4K3/R7 w - - 0 1", &["R1a3", "R5a3"]),
        ("4k3/8/8/8/8/Q7/8/Q1Q1K3 w - - 0 1", &["Qa1b2", "Qcb2", "Q3b2"]),
        ("4k3/8/8/8/8/8/8/1N2KN2 w - - 0 1", &["Nbd2", "Nfd2"]),
    ] {
        let all = sans(&mut chess(fen));
        for san in want {
            assert!(all.contains(&san.to_string()), "{san} in {all:?}");
        }
    }
}

#[test]
fn find_move_reads_san_uci_and_decorated_input() {
    let mut start = chess(START);
    for (text, uci) in [
        ("e4", "e2e4"),
        ("e2e4", "e2e4"),
        ("E2E4", "e2e4"),
        ("**Nf3**", "g1f3"),
        ("`g1f3`.", "g1f3"),
        ("\"Nc3\"", "b1c3"),
        ("'a3'", "a2a3"),
    ] {
        assert_eq!(uci_of(&mut start, text).as_deref(), Some(uci), "{text}");
    }
    let mut castle = chess(CASTLING);
    for (text, uci) in [("O-O", "e1g1"), ("0-0", "e1g1"), ("0-0-0", "e1c1"), ("O-O-O", "e1c1"), ("Rxa8+", "a1a8")] {
        assert_eq!(uci_of(&mut castle, text).as_deref(), Some(uci), "{text}");
    }
    let mut promote = chess("8/4P1k1/8/8/8/8/8/4K3 w - - 0 1");
    assert_eq!(uci_of(&mut promote, "e8=Q").as_deref(), Some("e7e8q"));
    assert_eq!(uci_of(&mut promote, "e7e8r").as_deref(), Some("e7e8r"));
}

#[test]
fn find_move_rejects_illegal_and_non_spec_text() {
    let mut start = chess(START);
    for text in ["", "e5", "Ke2", "Nf3!", "e4?", "e2e5", "nf3", "move", " Nf3", "Nf3\u{a0}"] {
        assert_eq!(uci_of(&mut start, text), None, "{text}");
    }
    assert_eq!(uci_of(&mut chess(CASTLING), "O-0"), None, "half-digit castling");
}

// ---------- Status ----------

#[test]
fn status_reports_mate_stalemate_and_each_draw() {
    let mut fools = chess(START);
    play(&mut fools, &["f2f3", "e7e5", "g2g4", "d8h4"]);
    assert!(fools.in_check());
    for (mut position, status) in [
        (fools, Status::Checkmate),
        (chess("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"), Status::Stalemate),
        (chess("8/8/4k3/8/8/4K3/8/8 w - - 0 1"), Status::Draw),
        (chess("8/8/4k3/8/8/4KN2/8/8 w - - 0 1"), Status::Draw),
        (chess("8/8/4k3/8/8/4KB2/8/8 w - - 0 1"), Status::Draw),
        (chess("8/8/4k3/8/8/4KR2/8/8 w - - 0 1"), Status::Playing),
        (chess("8/8/4k3/8/8/3NKN2/8/8 w - - 0 1"), Status::Playing),
        (chess("8/8/4k3/8/8/4KR2/8/8 w - - 100 80"), Status::Draw),
        (chess("8/8/4k3/8/8/4KR2/8/8 w - - 99 80"), Status::Playing),
    ] {
        assert_eq!(position.status(), status, "{}", position.fen());
    }
}

#[test]
fn threefold_repetition_is_a_draw_and_undo_forgets_it() {
    let mut game = chess(START);
    let shuffle = ["g1f3", "g8f6", "f3g1", "f6g8"];
    play(&mut game, &shuffle);
    assert_eq!(game.status(), Status::Playing, "twice");
    play(&mut game, &shuffle);
    assert_eq!(game.status(), Status::Draw, "three times");
    game.pop();
    assert_eq!(game.status(), Status::Playing);
}

#[test]
fn undo_at_the_loaded_position_returns_nothing() {
    let mut game = chess(START);
    assert_eq!(game.pop(), None);
    assert_eq!(game.unmake(), None);
    play(&mut game, &["e2e4"]);
    assert_eq!(game.ply(), 1);
    assert_eq!(game.pop().map(|m| m.uci()).as_deref(), Some("e2e4"));
    assert_eq!(game.ply(), 0);
}

// ---------- Properties ----------

/// Fixed seed, so a failing case replays bit for bit; `PROPTEST_CASES` sets how many cases run.
fn property_config() -> Config {
    Config { rng_seed: RngSeed::Fixed(0x676e_6f6d_7573), ..Config::default() }
}

/// Plays the legal move picked by each choice (modulo the number of legal moves) from `fen`.
fn random_game(fen: &str, choices: &[usize]) -> Chess {
    let mut game = chess(fen);
    for &choice in choices {
        let moves = game.moves();
        if moves.is_empty() {
            break;
        }
        game.push(&moves[choice % moves.len()]);
    }
    game
}

/// The same position with the colours swapped and the board flipped top to bottom.
fn mirrored(fen: &str) -> String {
    let fields: Vec<&str> = fen.split(' ').collect();
    let swap_case = |text: &str| -> String {
        text.chars()
            .map(|c| if c.is_ascii_uppercase() { c.to_ascii_lowercase() } else { c.to_ascii_uppercase() })
            .collect()
    };
    let placement: Vec<String> = fields[0].split('/').rev().map(swap_case).collect();
    let side = if fields[1] == "w" { "b" } else { "w" };
    let mut castling: Vec<char> = swap_case(fields[2]).chars().collect();
    castling.sort_by_key(|c| "KQkq-".find(*c));
    let en_passant = match fields[3].as_bytes() {
        [file, rank] => format!("{}{}", char::from(*file), char::from(b'1' + b'8' - rank)),
        _ => "-".to_string(),
    };
    let castling: String = castling.into_iter().collect();
    format!("{} {side} {castling} {en_passant} {} {}", placement.join("/"), fields[4], fields[5])
}

fn games() -> impl Strategy<Value = (&'static str, Vec<usize>)> {
    let starts = prop::sample::select(vec![START, KIWIPETE, POSITION_3, POSITION_4, POSITION_5]);
    (starts, prop::collection::vec(0..256usize, 0..40))
}

#[test]
fn mirroring_swaps_colours_ranks_and_rights() {
    assert_eq!(mirrored(POSITION_4), "r2q1rk1/pP1p2pp/Q4n2/bbp1p3/Np6/1B3NBn/pPPP1PPP/R3K2R b KQ - 0 1");
    assert_eq!(mirrored("4k3/8/8/8/4P3/8/8/4K3 b - e3 0 1"), "4k3/8/8/4p3/8/8/8/4K3 w - e6 0 1");
}

proptest! {
    #![proptest_config(property_config())]

    #[test]
    fn fen_output_parses_back_to_the_same_fen((fen, choices) in games()) {
        let game = random_game(fen, &choices);
        prop_assert_eq!(chess(&game.fen()).fen(), game.fen());
    }

    #[test]
    fn make_then_unmake_restores_the_exact_position((fen, choices) in games()) {
        let mut game = random_game(fen, &choices);
        let before = game.fen();
        for m in game.moves() {
            game.make(&m);
            game.unmake();
            prop_assert_eq!(game.fen(), before.clone(), "after {}", m.uci());
        }
    }

    #[test]
    fn legal_moves_are_pseudo_legal_and_never_leave_the_mover_in_check((fen, choices) in games()) {
        let mut game = random_game(fen, &choices);
        let mover = game.white_to_move();
        let pseudo = game.pseudo_legal_moves();
        for m in game.moves() {
            prop_assert!(pseudo.contains(&m));
            game.make(&m);
            prop_assert!(!game.king_attacked(mover), "{} leaves the king attacked", m.uci());
            game.unmake();
        }
    }

    #[test]
    fn mirrored_positions_have_the_same_move_tree_size((fen, choices) in games()) {
        let game = random_game(fen, &choices);
        let mut flipped = chess(&mirrored(&game.fen()));
        prop_assert_eq!(perft(&mut chess(&game.fen()), 2), perft(&mut flipped, 2), "{}", game.fen());
    }

    #[test]
    fn san_and_uci_of_every_legal_move_read_back_as_that_move((fen, choices) in games()) {
        let mut game = random_game(fen, &choices);
        for m in game.moves() {
            let san = game.san(&m);
            prop_assert_eq!(game.find_move(&san), Some(m), "SAN {}", san);
            prop_assert_eq!(game.find_move(&m.uci()), Some(m), "UCI {}", m.uci());
        }
    }

    #[test]
    fn counters_follow_the_rules_after_every_move((fen, choices) in games()) {
        let mut game = chess(fen);
        for &choice in &choices {
            let moves = game.moves();
            if moves.is_empty() {
                break;
            }
            let m = moves[choice % moves.len()];
            let (halfmove, fullmove, black_moved) = (game.halfmove, game.fullmove, !game.white_to_move());
            game.push(&m);
            let resets = m.piece == Kind::Pawn || m.captured.is_some();
            prop_assert_eq!(game.halfmove, if resets { 0 } else { halfmove + 1 });
            prop_assert_eq!(game.fullmove, fullmove + u32::from(black_moved));
        }
    }

    #[test]
    fn the_fen_parser_never_panics_on_arbitrary_text(text in "\\PC{0,90}") {
        let _ = Chess::new(&text);
    }

    #[test]
    fn the_fen_parser_accepts_only_what_it_can_write_back(
        text in "[pnbrqkPNBRQK0-9/]{1,40} [wbx] [KQkq-]{1,5} ([a-i][0-9]|-)( [0-9]{1,7}){0,3}"
    ) {
        if let Ok(game) = Chess::new(&text) {
            prop_assert!(valid_fen(&game.fen()));
        }
    }
}
