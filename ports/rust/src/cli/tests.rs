use super::*;

fn parse(args: &[&str]) -> Result<Command, UsageError> {
    let args: Vec<String> = args.iter().map(ToString::to_string).collect();
    parse_args(&args)
}

fn play(opponent: Option<&str>, human_white: Option<bool>, depth: u32) -> Command {
    Command::Play(Options { opponent: opponent.map(String::from), human_white, depth })
}

#[test]
fn flags_parse_into_commands() {
    let mate = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1";
    for (args, command) in [
        (&[][..], play(None, None, DEFAULT_DEPTH)),
        (&["--about"], Command::About),
        (&["--agents"], Command::Agents),
        (&["--help"], Command::Help),
        (&["-h"], Command::Help),
        (&["--depth", "5", "--about", "--bogus"], Command::About),
        (&["--about", "--color", "x"], Command::About),
        (&["--perft", "99"], Command::Perft { depth: 99, fen: START.to_string() }),
        (&["--perft", "1", ""], Command::Perft { depth: 1, fen: START.to_string() }),
        (&["--perft", "1", "  "], Command::Perft { depth: 1, fen: START.to_string() }),
        (&["--perft", "1", "--about"], Command::Perft { depth: 1, fen: "--about".to_string() }),
        (&["--perft", "3"], Command::Perft { depth: 3, fen: START.to_string() }),
        (&["--perft", "2", mate], Command::Perft { depth: 2, fen: mate.to_string() }),
        (
            &["--perft", "2", "6k1/5ppp/8/8/8/8/5PPP/R5K1", "w", "-", "-"],
            Command::Perft { depth: 2, fen: "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - -".to_string() },
        ),
        (&["--bestmove", "1", mate], Command::BestMove { depth: 1, fen: mate.to_string() }),
        (&["--opponent", "codex"], play(Some("codex"), None, DEFAULT_DEPTH)),
        (&["--color", "b", "--depth", "1"], play(None, Some(false), 1)),
        (&["--color", "w", "--opponent", "auto", "--depth", "5"], play(Some("auto"), Some(true), 5)),
    ] {
        assert_eq!(parse(args), Ok(command), "{args:?}");
    }
}

#[test]
fn malformed_command_lines_are_usage_errors_naming_the_problem() {
    for (args, problem) in [
        (&["--perft"][..], "--perft DEPTH must be a whole number from 1 to 99"),
        (&["--perft", "0"], "--perft DEPTH must be a whole number from 1 to 99"),
        (&["--perft", "2x"], "--perft DEPTH must be a whole number from 1 to 99"),
        (&["--perft", "+2"], "--perft DEPTH must be a whole number from 1 to 99"),
        (&["--perft", ""], "--perft DEPTH must be a whole number from 1 to 99"),
        (&["--perft", "99999999999"], "--perft DEPTH must be a whole number from 1 to 99"),
        (&["--bestmove", "x", "fen"], "--bestmove DEPTH must be a whole number from 1 to 99"),
        (&["--perft", "100"], "--perft DEPTH must be a whole number from 1 to 99"),
        (&["--bestmove", "2"], "--bestmove needs a FEN"),
        (&["--bestmove", "2", "  "], "--bestmove needs a FEN"),
        (&["--color", "x", "--about"], "--color must be w or b, not x"),
        (&["--perft=2"], "unknown argument --perft=2"),
        (&["--depth", "0"], "--depth must be a whole number from 1 to 5, not 0"),
        (&["--depth", "6"], "--depth must be a whole number from 1 to 5, not 6"),
        (&["--depth"], "--depth needs a value"),
        (&["--depth", "x"], "--depth must be a whole number from 1 to 5, not x"),
        (&["--color", "white"], "--color must be w or b, not white"),
        (&["--color"], "--color needs a value"),
        (&["--opponent"], "--opponent needs a value"),
        (&["--fast"], "unknown argument --fast"),
        (&["e4"], "unknown argument e4"),
    ] {
        assert_eq!(parse(args), Err(UsageError(problem.to_string())), "{args:?}");
    }
}

#[test]
fn usage_errors_print_the_problem_then_the_usage() {
    let error = UsageError("unknown argument --fast".to_string());
    assert_eq!(error.to_string(), format!("unknown argument --fast\n{USAGE}"));
}

#[test]
fn xorshift_picks_spread_below_the_bound() {
    let mut rng = Xorshift::new(42);
    let picks: Vec<usize> = (0..1000).map(|_| rng.below(3)).collect();
    for index in 0..3 {
        let hits = picks.iter().filter(|&&p| p == index).count();
        assert!((250..=420).contains(&hits), "index {index} picked {hits} times of 1000");
    }
}

#[test]
fn xorshift_follows_the_13_7_17_sequence() {
    // Reference values from an independent xorshift64 (13, 7, 17) run from state 43.
    let want: [u64; 5] = [
        46_537_075_435,
        12_685_210_767_805_585_150,
        1_156_789_259_011_059_539,
        15_956_110_530_553_476_429,
        14_455_781_104_615_785_191,
    ];
    let mut rng = Xorshift::new(42);
    let states: Vec<u64> = want
        .iter()
        .map(|_| {
            rng.below(1);
            rng.0
        })
        .collect();
    assert_eq!(states, want);
}

#[test]
fn xorshift_is_deterministic_for_a_seed_and_survives_a_zero_seed() {
    let sequence = |seed| {
        let mut rng = Xorshift::new(seed);
        (0..8).map(|_| rng.below(1000)).collect::<Vec<_>>()
    };
    assert_eq!(sequence(7), sequence(7));
    assert_ne!(sequence(7), sequence(8));
    assert!(sequence(0).iter().any(|&x| x != 0), "a zero state would repeat zero forever");
}

#[test]
fn xorshift_below_zero_or_one_is_zero() {
    let mut rng = Xorshift::from_clock();
    assert_eq!((rng.below(0), rng.below(1)), (0, 0));
}
