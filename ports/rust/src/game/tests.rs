use super::*;
use crate::agents::SPECS;
use std::collections::VecDeque;
use std::path::PathBuf;

const BANNER_TAIL: &str = "Type a move (e4, Nf3, e7e8q), 'moves', 'undo', 'help' or 'quit'. Type 'about' for more.";
/// ports/SPEC.md pins the help line byte for byte.
const SPEC_HELP: &str =
    "Moves: SAN (e4, Nf3, O-O, e8=Q) or UCI (e2e4, e7e8q). Commands: moves, undo, about, help, quit.";

fn options(opponent: Option<&str>, human_white: Option<bool>) -> Options {
    Options { opponent: opponent.map(String::from), human_white, depth: 1 }
}

/// Agents as detected: `(id, installed, ready)` per SPEC agent, in table order.
fn agents(states: [(bool, bool); 3]) -> Vec<Agent> {
    SPECS
        .iter()
        .zip(states)
        .map(|(spec, (installed, ready))| Agent {
            spec,
            path: installed.then(|| PathBuf::from(format!("/bin/{}", spec.id))),
            ready,
            active: false,
        })
        .collect()
}

const NONE_INSTALLED: [(bool, bool); 3] = [(false, false); 3];
const CLAUDE_READY: [(bool, bool); 3] = [(true, true), (false, false), (false, false)];

struct Played {
    result: Result<(), GameError>,
    output: String,
    prompts: Vec<String>,
}

/// An agent reply in a script: its output, or `Err` for a run that timed out.
type Reply = Result<&'static str, ()>;
const TIMED_OUT: Reply = Err(());

fn reply(scripted: &Reply) -> Result<String, AgentError> {
    scripted.map(String::from).map_err(|()| AgentError::TimedOut)
}

/// Plays a game in memory: `input` is what the human types, `replies` what the agent answers, in order.
fn play_game(options: &Options, found: &[Agent], input: &str, replies: &[Reply]) -> Played {
    play_game_bytes(options, found, input.as_bytes(), replies)
}

/// [`play_game`] with input that need not be UTF-8.
fn play_game_bytes(options: &Options, found: &[Agent], mut input: &[u8], replies: &[Reply]) -> Played {
    let mut replies: VecDeque<Result<String, AgentError>> = replies.iter().map(reply).collect();
    let mut prompts = Vec::new();
    let mut ask_agent = |_: &Agent, prompt: &str| {
        prompts.push(prompt.to_string());
        replies.pop_front().expect("the test scripted enough agent replies")
    };
    let mut output = Vec::new();
    let session =
        Session { input: &mut input, output: &mut output, agents: found, ask_agent: &mut ask_agent, pick: &mut |_| 0 };
    let result = play(options, session);
    Played { result, output: String::from_utf8(output).unwrap(), prompts }
}

fn count_lines(output: &str, line: &str) -> usize {
    output.lines().filter(|l| *l == line).count()
}

// ---------- Setup ----------

#[test]
fn start_prints_the_no_agent_hint_and_the_banner() {
    let game = play_game(&options(Some("engine"), None), &agents(NONE_INSTALLED), "quit\n", &[]);
    assert!(game.result.is_ok());
    assert!(game.output.starts_with(&format!("{NO_AGENT}\nYou are White against Gnomus engine. {BANNER_TAIL}\n")));
}

#[test]
fn the_hint_is_left_out_once_any_agent_is_installed() {
    let installed = [(false, false), (true, false), (false, false)];
    let game = play_game(&options(Some("engine"), None), &agents(installed), "quit\n", &[]);
    assert!(!game.output.contains(NO_AGENT), "{}", game.output);
}

#[test]
fn without_flags_the_game_asks_for_a_side_and_an_opponent() {
    let game = play_game(&options(None, None), &agents(CLAUDE_READY), "b\nengine\nquit\n", &[]);
    let expected_start = "Play as White or Black? [w/b] Opponents: engine, claude\nOpponent [engine]: ";
    assert!(game.output.starts_with(expected_start), "{}", game.output);
    assert!(game.output.contains(&format!("You are Black against Gnomus engine. {BANNER_TAIL}")), "{}", game.output);
    assert_eq!(count_lines(&game.output, "Gnomus engine plays Nc3"), 1, "the engine opens for White");
}

#[test]
fn empty_answers_and_end_of_input_take_the_defaults() {
    let defaults = play_game(&options(None, None), &agents(NONE_INSTALLED), "\n\nquit\n", &[]);
    assert!(defaults.output.contains("Opponent [engine]: You are White against Gnomus engine."), "{}", defaults.output);
    let closed = play_game(&options(None, None), &agents(NONE_INSTALLED), "", &[]);
    assert!(closed.result.is_ok());
    assert!(closed.output.contains("You are White against Gnomus engine."), "{}", closed.output);
    assert!(closed.output.ends_with("White to move> "), "the game ends when input ends: {}", closed.output);
}

#[test]
fn an_empty_opponent_answer_is_the_engine_even_with_an_agent_ready() {
    let game = play_game(&options(None, None), &agents(CLAUDE_READY), "\n\nquit\n", &[]);
    assert!(game.output.contains("Opponent [engine]: You are White against Gnomus engine."), "{}", game.output);
}

#[test]
fn the_question_lists_every_installed_agent_and_takes_an_id() {
    let installed_only = [(true, false), (false, false), (true, true)];
    let game = play_game(&options(None, Some(true)), &agents(installed_only), "claude\nquit\n", &[]);
    assert!(game.output.starts_with("Opponents: engine, claude, gemini\nOpponent [engine]: "), "{}", game.output);
    assert!(game.output.contains("You are White against Claude Code."), "{}", game.output);
}

#[test]
fn an_answer_that_names_no_listed_opponent_is_the_engine() {
    let installed = [(true, true), (false, false), (true, true)];
    for answer in ["1", "2", "nobody", "codex", "auto", "Claude"] {
        let game = play_game(&options(None, Some(true)), &agents(installed), &format!("{answer}\nquit\n"), &[]);
        assert!(game.result.is_ok(), "{answer}");
        assert!(game.output.contains("You are White against Gnomus engine."), "{answer}: {}", game.output);
    }
}

#[test]
fn naming_an_opponent_without_a_colour_plays_white() {
    let game = play_game(&options(Some("engine"), None), &agents(NONE_INSTALLED), "quit\n", &[]);
    assert!(!game.output.contains("Play as White or Black?"), "{}", game.output);
}

#[test]
fn auto_picks_the_first_ready_agent_or_the_engine() {
    let with_agent = play_game(&options(Some("auto"), Some(true)), &agents(CLAUDE_READY), "quit\n", &[]);
    assert!(with_agent.output.contains("You are White against Claude Code."), "{}", with_agent.output);
    let installed_only = [(true, false), (false, false), (false, false)];
    let without = play_game(&options(Some("auto"), Some(true)), &agents(installed_only), "quit\n", &[]);
    assert!(without.output.contains("You are White against Gnomus engine."), "{}", without.output);
}

#[test]
fn a_signed_out_agent_is_tried_with_a_warning() {
    let installed_only = [(true, false), (false, false), (false, false)];
    let game = play_game(&options(Some("claude"), Some(true)), &agents(installed_only), "quit\n", &[]);
    assert_eq!(count_lines(&game.output, "warning: claude is installed but looks signed out; trying anyway."), 1);
    assert!(game.output.contains("You are White against Claude Code."), "{}", game.output);
}

#[test]
fn unknown_and_missing_opponents_stop_before_the_game() {
    let unknown = play_game(&options(Some("deep-blue"), None), &agents(CLAUDE_READY), "", &[]);
    assert_eq!(unknown.result.unwrap_err().to_string(), "unknown opponent \"deep-blue\"");
    let empty = play_game(&options(Some(""), None), &agents(CLAUDE_READY), "", &[]);
    assert_eq!(empty.result.unwrap_err().to_string(), "unknown opponent \"\"");
    let missing = play_game(&options(Some("codex"), None), &agents(CLAUDE_READY), "", &[]);
    assert_eq!(missing.result.unwrap_err().to_string(), "codex is not installed (not on PATH).");
    assert!(!missing.output.contains("You are"), "{}", missing.output);
}

// ---------- Human turns ----------

#[test]
fn commands_print_about_help_moves_and_errors() {
    let input = "\nabout\nhelp\nmoves\nKe2\nexit\n";
    let game = play_game(&options(Some("engine"), Some(true)), &agents(NONE_INSTALLED), input, &[]);
    let output = &game.output;
    assert!(output.contains(&format!("> {ABOUT}\n")), "{output}");
    assert_eq!(count_lines(output, &format!("White to move> {SPEC_HELP}")), 1, "{output}");
    let moves = "White to move> Nc3, Na3, Nh3, Nf3, a3, a4, b3, b4, c3, c4, d3, d4, e3, e4, f3, f4, g3, g4, h3, h4";
    assert_eq!(count_lines(output, moves), 1, "{output}");
    assert_eq!(count_lines(output, "White to move> Not a legal move: Ke2. Type 'moves' to list them."), 1, "{output}");
    assert_eq!(output.matches("White to move> ").count(), 6, "one prompt per line typed: {output}");
}

#[test]
fn a_line_is_decoded_lossily_and_trimmed_of_spaces_and_tabs_only() {
    let long = "x".repeat(100_000);
    let cases: [(&[u8], &str); 6] = [
        (b"\x81", "White to move> Not a legal move: \u{fffd}. Type 'moves' to list them."),
        (long.as_bytes(), "xxx. Type 'moves' to list them."),
        ("\u{a0}e4\u{a0}".as_bytes(), "White to move> Not a legal move: \u{a0}e4\u{a0}. Type 'moves' to list them."),
        (b"e4 please", "White to move> Not a legal move: e4 please. Type 'moves' to list them."),
        (b" \te4\t ", "Gnomus engine plays Nc6"),
        (b"e4\r", "Gnomus engine plays Nc6"),
    ];
    for (line, expected) in cases {
        let input = [line, b"\nquit\n"].concat();
        let game = play_game_bytes(&options(Some("engine"), Some(true)), &agents(NONE_INSTALLED), &input, &[]);
        assert!(game.result.is_ok());
        assert!(game.output.contains(expected), "{expected}: {}", &game.output[..game.output.len().min(600)]);
    }
}

#[test]
fn the_board_is_printed_white_at_the_bottom() {
    let game = play_game(&options(Some("engine"), Some(true)), &agents(NONE_INSTALLED), "quit\n", &[]);
    let board = "  +-----------------+
8 | r n b q k b n r |
7 | p p p p p p p p |
6 | . . . . . . . . |
5 | . . . . . . . . |
4 | . . . . . . . . |
3 | . . . . . . . . |
2 | P P P P P P P P |
1 | R N B Q K B N R |
  +-----------------+
    a b c d e f g h
White to move> ";
    assert!(game.output.ends_with(board), "{}", game.output);
}

#[test]
fn undo_takes_back_a_full_turn_or_says_there_is_nothing() {
    let input = "undo\ne4\nundo\nquit\n";
    let game = play_game(&options(Some("claude"), Some(true)), &agents(CLAUDE_READY), input, &[Ok("MOVE: e5")]);
    assert_eq!(count_lines(&game.output, "White to move> Nothing to undo."), 1, "{}", game.output);
    assert_eq!(count_lines(&game.output, "Claude Code plays e5"), 1, "{}", game.output);
    let last_board = game.output.rsplit("  +-----------------+\n8 |").next().unwrap();
    assert!(last_board.contains("2 | P P P P P P P P |"), "e4 was taken back: {}", game.output);
}

#[test]
fn undo_after_the_engine_opened_takes_its_move_back_and_it_moves_again() {
    let game = play_game(&options(Some("engine"), Some(false)), &agents(NONE_INSTALLED), "undo\nquit\n", &[]);
    assert!(!game.output.contains("Nothing to undo."), "{}", game.output);
    assert_eq!(game.output.matches("Gnomus engine plays").count(), 2, "opening and replay: {}", game.output);
}

#[test]
fn undo_as_black_takes_back_a_full_turn_and_returns_to_black() {
    let input = "e5
undo
quit
";
    let game = play_game(&options(Some("engine"), Some(false)), &agents(NONE_INSTALLED), input, &[]);
    assert_eq!(game.output.matches("Gnomus engine plays").count(), 2, "opening and reply: {}", game.output);
    let last_board = game
        .output
        .rsplit(
            "  +-----------------+
8 |",
        )
        .next()
        .unwrap();
    assert!(last_board.contains("7 | p p p p p p p p |") && last_board.contains("3 | . . N"), "{}", game.output);
    assert!(last_board.ends_with("Black to move> "), "{}", game.output);
}

#[test]
fn the_prompt_shows_check() {
    let replies = [Ok("MOVE: e6"), Ok("MOVE: Bb4")];
    let game = play_game(
        &options(Some("claude"), Some(true)),
        &agents(CLAUDE_READY),
        "d4
a3
quit
",
        &replies,
    );
    assert_eq!(game.output.matches("White to move (check)> ").count(), 1, "{}", game.output);
}

// ---------- Computer turns and the end of the game ----------

#[test]
fn an_agent_move_is_announced_with_the_agent_name_after_one_thinking_line() {
    let game = play_game(&options(Some("claude"), Some(true)), &agents(CLAUDE_READY), "e4\nquit\n", &[Ok("move: e5")]);
    assert_eq!(count_lines(&game.output, "Claude Code is thinking..."), 1);
    assert_eq!(count_lines(&game.output, "Claude Code plays e5"), 1);
    assert_eq!(game.prompts.len(), 1);
    assert!(game.prompts[0].contains("\nMoves so far: e4\n"), "{}", game.prompts[0]);
}

#[test]
fn a_failing_agent_gets_one_retry_then_the_engine_plays() {
    let replies = [Ok("thinking about it"), TIMED_OUT];
    let game = play_game(&options(Some("claude"), Some(true)), &agents(CLAUDE_READY), "e4\nquit\n", &replies);
    assert_eq!(game.prompts.len(), 2, "two attempts with the same prompt");
    assert_eq!(game.prompts[0], game.prompts[1]);
    let lines: Vec<&str> = game.output.lines().collect();
    let fallback = "claude did not answer with a legal move (timed out); the engine plays instead.";
    let at = lines.iter().position(|l| *l == fallback).expect("the fallback line");
    assert!(lines[at + 1].starts_with("Gnomus engine plays "), "{}", game.output);
    assert_eq!(count_lines(&game.output, "Claude Code is thinking..."), 1);
}

#[test]
fn the_fallback_snippet_is_clean_single_spaced_and_capped() {
    let hostile = "\x1b]0;pwned title\x07 hello \x1b[?1049h\x1b[2J \u{9b}31m bell\x07 MOVE: \x1b[?25he4";
    assert_eq!(snippet(hostile), "hello 31m bell MOVE: e4");
    assert_eq!(snippet("\x1b[31mout of\n\n  quota\x1b[0m\t!"), "out of quota !");
    assert_eq!(snippet(&"x".repeat(500)), "x".repeat(120));
    assert_eq!(snippet(""), "");
}

#[test]
fn checkmate_names_the_winner() {
    let replies = [Ok("MOVE: e5"), Ok("MOVE: Qh4#")];
    let game = play_game(&options(Some("claude"), Some(true)), &agents(CLAUDE_READY), "f3\ng4\n", &replies);
    assert!(game.result.is_ok());
    assert!(game.output.ends_with("Checkmate. Black wins.\n"), "{}", game.output);
}

// Sam Loyd's ten-move stalemate: Black is left without a move.
#[test]
fn stalemate_ends_the_game_as_a_draw() {
    let replies = [
        "MOVE: a5",
        "MOVE: Ra6",
        "MOVE: h5",
        "MOVE: Rah6",
        "MOVE: f6",
        "MOVE: Kf7",
        "MOVE: Qd3",
        "MOVE: Qh7",
        "MOVE: Kg6",
    ]
    .map(Ok);
    let input = "e3\nQh5\nQxa5\nh4\nQxc7\nQxd7+\nQxb7\nQxb8\nQxc8\nQe6\n";
    let game = play_game(&options(Some("claude"), Some(true)), &agents(CLAUDE_READY), input, &replies);
    assert!(game.output.ends_with("\nStalemate. Draw.\n"), "{}", game.output);
}

#[test]
fn threefold_repetition_ends_the_game_as_a_draw() {
    let replies = [Ok("MOVE: Nf6"), Ok("MOVE: Ng8"), Ok("MOVE: Nf6"), Ok("MOVE: Ng8")];
    let input = "Nf3\nNg1\nNf3\nNg1\n";
    let game = play_game(&options(Some("claude"), Some(true)), &agents(CLAUDE_READY), input, &replies);
    assert!(game.output.ends_with("\nDraw.\n"), "{}", game.output);
}

// ---------- Errors ----------

/// Output that fails once `calls_left` writes and flushes have succeeded.
struct FailingOutput {
    calls_left: usize,
    calls: usize,
}

impl FailingOutput {
    fn new(calls_left: usize) -> FailingOutput {
        FailingOutput { calls_left, calls: 0 }
    }

    fn call(&mut self) -> io::Result<()> {
        self.calls += 1;
        if self.calls > self.calls_left {
            return Err(io::Error::from(io::ErrorKind::BrokenPipe));
        }
        Ok(())
    }
}

impl Write for FailingOutput {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.call().map(|()| bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.call()
    }
}

struct Script {
    options: Options,
    agents: [(bool, bool); 3],
    input: &'static str,
    replies: &'static [Reply],
}

/// Plays `script` into `output`; returns the result and how many write and flush calls were made.
fn play_script(script: &Script, calls_left: usize) -> (Result<(), GameError>, usize) {
    let found = agents(script.agents);
    let mut replies = script.replies.iter().map(reply);
    let mut ask_agent = |_: &Agent, _: &str| replies.next().expect("the script has enough replies");
    let mut output = FailingOutput::new(calls_left);
    let session = Session {
        input: &mut script.input.as_bytes(),
        output: &mut output,
        agents: &found,
        ask_agent: &mut ask_agent,
        pick: &mut |_| 0,
    };
    let result = play(&script.options, session);
    (result, output.calls)
}

#[test]
fn every_failed_write_ends_the_game_with_that_error() {
    let installed_only = [(true, false), (false, false), (false, false)];
    let scripts = [
        Script {
            options: options(None, None),
            agents: installed_only,
            input: "w\nclaude\n\nabout\nhelp\nmoves\nKe2\nundo\ne4\nundo\nquit\n",
            replies: &[Ok("no idea"), TIMED_OUT],
        },
        Script {
            options: options(Some("claude"), Some(true)),
            agents: CLAUDE_READY,
            input: "f3\ng4\n",
            replies: &[Ok("MOVE: e5"), Ok("MOVE: Qh4")],
        },
        Script {
            options: options(Some("claude"), Some(true)),
            agents: CLAUDE_READY,
            input: "Nf3\nNg1\nNf3\nNg1\n",
            replies: &[Ok("MOVE: Nf6"), Ok("MOVE: Ng8"), Ok("MOVE: Nf6"), Ok("MOVE: Ng8")],
        },
    ];
    for (number, script) in scripts.iter().enumerate() {
        let (finished, calls) = play_script(script, usize::MAX);
        assert!(finished.is_ok(), "script {number} plays through: {finished:?}");
        for calls_left in 0..calls {
            let (result, _) = play_script(script, calls_left);
            assert!(
                matches!(result, Err(GameError::Io(ref e)) if e.kind() == io::ErrorKind::BrokenPipe),
                "script {number}, failing after {calls_left} calls: {result:?}"
            );
        }
    }
}

#[test]
fn io_errors_display_and_chain_the_underlying_error() {
    let error = GameError::from(io::Error::from(io::ErrorKind::BrokenPipe));
    assert_eq!(error.to_string(), io::Error::from(io::ErrorKind::BrokenPipe).to_string());
    assert!(std::error::Error::source(&error).is_some());
    assert!(std::error::Error::source(&GameError::UnknownOpponent("x".to_string())).is_none());
}
