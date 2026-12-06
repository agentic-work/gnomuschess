//! Command-line parsing and the process-level wiring of stdin, stdout, the environment and the clock.

use crate::agents::{self, Limits, SearchPath};
use crate::chess::{Chess, START, perft};
use crate::engine;
use crate::game::{self, ABOUT, DEFAULT_DEPTH, GameError, NO_AGENT, Options, Session};
use std::fmt;
use std::io::{self, Write};
use std::process::ExitCode;

/// Printed with every usage error and for `--help`.
pub const USAGE: &str = "usage: gnomuschess [--opponent engine|auto|claude|codex|gemini] [--color w|b] [--depth 1-5]
       gnomuschess --agents | --about
       gnomuschess --perft DEPTH [FEN]
       gnomuschess --bestmove DEPTH FEN";
/// Exit status for usage errors, bad FENs and unavailable opponents (ports/SPEC.md).
const USAGE_EXIT: u8 = 2;
/// ports/SPEC.md pins this as the whole of stderr for a refused FEN, so the FEN that `BadFen` quotes stays unsaid.
const BAD_FEN: &str = "gnomuschess: bad FEN";
const DEPTH_RANGE: std::ops::RangeInclusive<u32> = 1..=5;
/// ports/SPEC.md: no search deeper than this can finish, and the cap keeps the recursion far inside the stack.
const SEARCH_DEPTH_RANGE: std::ops::RangeInclusive<u32> = 1..=99;

/// What the command line asks for.
#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    /// `--about`.
    About,
    /// `--agents`.
    Agents,
    /// `--help` or `-h`.
    Help,
    /// `--perft DEPTH [FEN]`.
    Perft {
        /// Plies to count.
        depth: u32,
        /// The position; the start position when none was given.
        fen: String,
    },
    /// `--bestmove DEPTH FEN`.
    BestMove {
        /// Search depth.
        depth: u32,
        /// The position.
        fen: String,
    },
    /// An interactive game.
    Play(Options),
}

/// A command line that does not follow [`USAGE`].
#[derive(Debug, PartialEq, Eq)]
pub struct UsageError(String);

impl fmt::Display for UsageError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}\n{USAGE}", self.0)
    }
}

impl std::error::Error for UsageError {}

/// A number in `range` written with ASCII digits only (`u32::from_str` would also take a `+`).
fn whole_number(text: &str, range: &std::ops::RangeInclusive<u32>) -> Option<u32> {
    let digits = !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    digits.then(|| text.parse().ok()).flatten().filter(|n| range.contains(n))
}

/// The DEPTH of `--perft` and `--bestmove`.
fn depth_argument(flag: &str, text: Option<&str>) -> Result<u32, UsageError> {
    text.and_then(|t| whole_number(t, &SEARCH_DEPTH_RANGE)).ok_or_else(|| {
        let (low, high) = SEARCH_DEPTH_RANGE.into_inner();
        UsageError(format!("{flag} DEPTH must be a whole number from {low} to {high}"))
    })
}

/// The FEN of `--perft` and `--bestmove`: every remaining argument, or `None` when that is only spaces.
fn fen_argument<'a>(rest: impl Iterator<Item = &'a str>) -> Option<String> {
    let fen = rest.collect::<Vec<_>>().join(" ");
    (!fen.chars().all(|c| c == ' ')).then_some(fen)
}

fn value<'a>(flag: &str, text: Option<&'a str>) -> Result<&'a str, UsageError> {
    text.ok_or_else(|| UsageError(format!("{flag} needs a value")))
}

/// Parses the arguments after the program name. `--perft` and `--bestmove` take every remaining
/// argument as the FEN, so it may be given unquoted.
///
/// # Errors
/// A [`UsageError`] naming the first argument that does not fit [`USAGE`].
pub fn parse_args(args: &[String]) -> Result<Command, UsageError> {
    let mut options = Options { opponent: None, human_white: None, depth: DEFAULT_DEPTH };
    let mut rest = args.iter().map(String::as_str);
    while let Some(flag) = rest.next() {
        match flag {
            "--about" => return Ok(Command::About),
            "--agents" => return Ok(Command::Agents),
            "-h" | "--help" => return Ok(Command::Help),
            "--perft" => {
                let depth = depth_argument(flag, rest.next())?;
                return Ok(Command::Perft { depth, fen: fen_argument(rest).unwrap_or_else(|| START.to_string()) });
            }
            "--bestmove" => {
                let depth = depth_argument(flag, rest.next())?;
                let fen = fen_argument(rest).ok_or_else(|| UsageError("--bestmove needs a FEN".to_string()))?;
                return Ok(Command::BestMove { depth, fen });
            }
            "--opponent" => options.opponent = Some(value(flag, rest.next())?.to_string()),
            "--color" => {
                options.human_white = match value(flag, rest.next())? {
                    "w" => Some(true),
                    "b" => Some(false),
                    other => return Err(UsageError(format!("--color must be w or b, not {other}"))),
                };
            }
            "--depth" => {
                let text = value(flag, rest.next())?;
                options.depth = whole_number(text, &DEPTH_RANGE).ok_or_else(|| {
                    let (low, high) = DEPTH_RANGE.into_inner();
                    UsageError(format!("--depth must be a whole number from {low} to {high}, not {text}"))
                })?;
            }
            other => return Err(UsageError(format!("unknown argument {other}"))),
        }
    }
    Ok(Command::Play(options))
}

/// xorshift64, seeded from the clock: engine ties should vary from game to game.
struct Xorshift(u64);

impl Xorshift {
    fn new(seed: u64) -> Xorshift {
        // Zero maps to zero under xorshift; an odd state never reaches it.
        Xorshift(seed | 1)
    }

    fn from_clock() -> Xorshift {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
        Xorshift::new(now.as_secs() ^ u64::from(now.subsec_nanos()))
    }

    /// An index below `n` (0 when `n` is 0).
    fn below(&mut self, n: usize) -> usize {
        // Marsaglia's (13, 7, 17) xorshift64 triple: full period over the non-zero states.
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        let n = n.max(1) as u64;
        #[expect(clippy::cast_possible_truncation, reason = "x % n < n, and n came from a usize")]
        let index = (x % n) as usize;
        index
    }
}

fn fail(error: &impl fmt::Display) -> ExitCode {
    eprintln!("{error}");
    ExitCode::from(USAGE_EXIT)
}

fn print(text: &impl fmt::Display) -> ExitCode {
    match writeln!(io::stdout(), "{text}") {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => io_error(&e),
    }
}

fn io_error(error: &io::Error) -> ExitCode {
    eprintln!("gnomuschess: {error}");
    ExitCode::FAILURE
}

fn list_agents() -> ExitCode {
    let found = agents::detect(&SearchPath::from_env(), &|key| std::env::var_os(key));
    let mut lines: Vec<String> = found.iter().map(agents::Agent::line).collect();
    if agents::all_missing(&found) {
        lines.push(NO_AGENT.to_string());
    }
    print(&lines.join("\n"))
}

fn play(options: &Options) -> ExitCode {
    let search = SearchPath::from_env();
    let found = agents::detect(&search, &|key| std::env::var_os(key));
    let mut ask_agent = |agent: &agents::Agent, prompt: &str| agents::ask(agent, prompt, &search, Limits::default());
    let mut rng = Xorshift::from_clock();
    let (mut input, mut output) = (io::stdin().lock(), io::stdout().lock());
    let session = Session {
        input: &mut input,
        output: &mut output,
        agents: &found,
        ask_agent: &mut ask_agent,
        pick: &mut |n| rng.below(n),
    };
    match game::play(options, session) {
        Ok(()) => ExitCode::SUCCESS,
        Err(GameError::Io(e)) => io_error(&e),
        Err(e @ GameError::NotInstalled(_)) => fail(&e),
        Err(e @ GameError::UnknownOpponent(_)) => fail(&format!("{e}\n{USAGE}")),
    }
}

/// Runs the command line `args` (without the program name) against the real process.
pub fn run(args: &[String]) -> ExitCode {
    let command = match parse_args(args) {
        Ok(command) => command,
        Err(usage) => return fail(&usage),
    };
    match command {
        Command::About => print(&ABOUT),
        Command::Help => print(&USAGE),
        Command::Agents => list_agents(),
        Command::Perft { depth, fen } => match Chess::new(&fen) {
            Ok(mut chess) => print(&perft(&mut chess, depth)),
            Err(_) => fail(&BAD_FEN),
        },
        Command::BestMove { depth, fen } => match Chess::new(&fen) {
            Ok(mut chess) => {
                let mut rng = Xorshift::from_clock();
                let best = engine::best_move(&mut chess, depth, |n| rng.below(n));
                print(&best.map_or_else(|| "(none)".to_string(), |m| m.uci()))
            }
            Err(_) => fail(&BAD_FEN),
        },
        Command::Play(options) => play(&options),
    }
}

#[cfg(test)]
mod tests;
