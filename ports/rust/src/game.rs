//! The interactive terminal game: choosing a side and an opponent, the move loop, and computer moves.
//!
//! Printed contract lines (ports/SPEC.md): the start banner, `<who> plays <SAN>`, the agent fallback
//! line, the about text and the no-agent hint.

use crate::agents::{self, Agent, AgentError};
use crate::chess::{Chess, Move, Piece, Status};
use crate::engine;
use std::fmt;
use std::io::{self, BufRead, Write};

/// The about text, shared word for word with the web and mobile settings.
pub const ABOUT: &str = "gnomus chess - https://github.com/agentic-work/gnomuschess
  https://gnomus.ai - What do you want to make?";
/// Printed when every agent is missing.
pub const NO_AGENT: &str = "No AI coding agent CLI found (Claude Code, Codex CLI or Gemini CLI)";
/// Who plays when no agent does, including agent fallbacks.
pub const ENGINE_NAME: &str = "Gnomus engine";
/// The opponent id that means the engine.
const ENGINE_ID: &str = "engine";
/// Engine depth when `--depth` is not given.
pub const DEFAULT_DEPTH: u32 = 3;

const BANNER_INSTRUCTIONS: &str =
    "Type a move (e4, Nf3, e7e8q), 'moves', 'undo', 'help' or 'quit'. Type 'about' for more.";
const HELP: &str = "Moves: SAN (e4, Nf3, O-O, e8=Q) or UCI (e2e4, e7e8q). Commands: moves, undo, about, help, quit.";
/// `undo` takes back the human's move and the computer's reply.
const PLIES_PER_TURN: usize = 2;
/// An agent gets this many tries to name a legal move before the engine plays.
const AGENT_ATTEMPTS: usize = 2;
/// Characters of a failed agent's output quoted in the fallback line.
const SNIPPET_CHARS: usize = 120;

/// Game settings from the command line; `None` means ask.
#[derive(Debug, PartialEq, Eq)]
pub struct Options {
    /// `engine`, `auto` or an agent id.
    pub opponent: Option<String>,
    /// The side the human plays.
    pub human_white: Option<bool>,
    /// Engine search depth.
    pub depth: u32,
}

/// Why a game could not start or go on.
#[derive(Debug)]
pub enum GameError {
    /// The named agent is not on PATH.
    NotInstalled(String),
    /// No agent has this id.
    UnknownOpponent(String),
    /// Reading the human's input or writing the game failed.
    Io(io::Error),
}

impl fmt::Display for GameError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            GameError::NotInstalled(id) => write!(f, "{id} is not installed (not on PATH)."),
            GameError::UnknownOpponent(id) => write!(f, "unknown opponent {id:?}"),
            GameError::Io(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for GameError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            GameError::Io(e) => Some(e),
            GameError::NotInstalled(_) | GameError::UnknownOpponent(_) => None,
        }
    }
}

impl From<io::Error> for GameError {
    fn from(e: io::Error) -> GameError {
        GameError::Io(e)
    }
}

/// Everything a game reads, writes or asks, injected so a whole game can run in memory.
pub struct Session<'a> {
    /// The human's lines.
    pub input: &'a mut dyn BufRead,
    /// Where the game is printed.
    pub output: &'a mut dyn Write,
    /// Detected agents, as from [`agents::detect`].
    pub agents: &'a [Agent],
    /// Runs an agent on a prompt and returns its output, as [`agents::ask`] does.
    pub ask_agent: &'a mut dyn FnMut(&Agent, &str) -> Result<String, AgentError>,
    /// Chooses among tied engine moves: an index below its argument.
    pub pick: &'a mut dyn FnMut(usize) -> usize,
}

/// Whether the game loop goes on after a turn.
#[derive(PartialEq, Eq)]
enum Flow {
    Continue,
    Stop,
}

struct Game<'a> {
    session: Session<'a>,
    chess: Chess,
    san_history: Vec<String>,
    human_white: bool,
    agent: Option<&'a Agent>,
    depth: u32,
}

/// Plays one game from the start position until it ends or the human quits (or input ends).
///
/// # Errors
/// The chosen opponent is unknown or not installed, or reading or writing fails.
pub fn play(options: &Options, mut session: Session<'_>) -> Result<(), GameError> {
    if agents::all_missing(session.agents) {
        writeln!(session.output, "{NO_AGENT}")?;
    }
    let human_white = match options.human_white {
        Some(white) => white,
        None if options.opponent.is_some() => true,
        None => !read_answer(&mut session, "Play as White or Black? [w/b] ")?
            .is_some_and(|a| a.to_lowercase().starts_with('b')),
    };
    let agent = choose_opponent(options.opponent.as_deref(), &mut session)?;
    let opponent = agent.map_or(ENGINE_NAME, |a| a.spec.name);
    let side = side_name(human_white);
    writeln!(session.output, "You are {side} against {opponent}. {BANNER_INSTRUCTIONS}")?;
    let mut game =
        Game { session, chess: Chess::start(), san_history: Vec::new(), human_white, agent, depth: options.depth };
    while game.turn()? == Flow::Continue {}
    Ok(())
}

fn side_name(white: bool) -> &'static str {
    if white { "White" } else { "Black" }
}

/// Prints `question` and reads one line of human input (ports/SPEC.md): the bytes up to a line feed, without a
/// carriage return before it, decoded as UTF-8 with U+FFFD and trimmed of spaces and tabs. `None` at the end of
/// input.
fn read_answer(session: &mut Session<'_>, question: &str) -> io::Result<Option<String>> {
    write!(session.output, "{question}")?;
    session.output.flush()?;
    let mut bytes = Vec::new();
    if session.input.read_until(b'\n', &mut bytes)? == 0 {
        return Ok(None);
    }
    let line = bytes.strip_suffix(b"\n").unwrap_or(&bytes);
    let line = line.strip_suffix(b"\r").unwrap_or(line);
    Ok(Some(String::from_utf8_lossy(line).trim_matches([' ', '\t']).to_string()))
}

/// The `--opponent` choice, or the answer to the opponent question when the option was left out.
fn choose_opponent<'a>(opponent: Option<&str>, session: &mut Session<'a>) -> Result<Option<&'a Agent>, GameError> {
    let agents = session.agents;
    let agent = match opponent {
        None => ask_opponent(session)?,
        Some(ENGINE_ID) => None,
        Some("auto") => agents.iter().find(|a| a.ready),
        Some(id) => {
            let agent =
                agents.iter().find(|a| a.spec.id == id).ok_or_else(|| GameError::UnknownOpponent(id.to_string()))?;
            if agent.path.is_none() {
                return Err(GameError::NotInstalled(id.to_string()));
            }
            Some(agent)
        }
    };
    if let Some(signed_out) = agent.filter(|a| !a.ready) {
        let id = signed_out.spec.id;
        writeln!(session.output, "warning: {id} is installed but looks signed out; trying anyway.")?;
    }
    Ok(agent)
}

/// Lists the engine and every installed agent by id. An agent run can cost money, so an answer that names none of
/// them, the empty one and the end of input included, is the engine (ports/SPEC.md).
fn ask_opponent<'a>(session: &mut Session<'a>) -> io::Result<Option<&'a Agent>> {
    let installed = session.agents.iter().filter(|a| a.path.is_some());
    let ids: Vec<&str> = std::iter::once(ENGINE_ID).chain(installed.clone().map(|a| a.spec.id)).collect();
    writeln!(session.output, "Opponents: {}", ids.join(", "))?;
    let answer = read_answer(session, &format!("Opponent [{ENGINE_ID}]: "))?;
    Ok(installed.into_iter().find(|a| answer.as_deref() == Some(a.spec.id)))
}

/// A failed agent's output for the fallback line: cleaned, runs of spaces as one, trimmed, capped.
fn snippet(output: &str) -> String {
    let clean = agents::clean_output(output);
    let words: Vec<&str> = clean.split(' ').filter(|word| !word.is_empty()).collect();
    words.join(" ").chars().take(SNIPPET_CHARS).collect()
}

/// The board, White at the bottom, with rank and file labels.
fn board_text(chess: &Chess) -> String {
    const FRAME: &str = "  +-----------------+";
    let mut lines = vec![FRAME.to_string()];
    for rank in (0..8).rev() {
        let row: Vec<String> =
            chess.board()[rank * 8..rank * 8 + 8].iter().map(|p| p.map_or('.', Piece::letter).to_string()).collect();
        lines.push(format!("{} | {} |", rank + 1, row.join(" ")));
    }
    lines.push(FRAME.to_string());
    lines.push("    a b c d e f g h".to_string());
    lines.join("\n")
}

impl Game<'_> {
    fn turn(&mut self) -> io::Result<Flow> {
        writeln!(self.session.output, "{}", board_text(&self.chess))?;
        let ending = match self.chess.status() {
            Status::Playing => {
                return if self.chess.white_to_move() == self.human_white {
                    self.human_turn()
                } else {
                    self.computer_turn()
                };
            }
            Status::Checkmate => format!("Checkmate. {} wins.", side_name(!self.chess.white_to_move())),
            Status::Stalemate => "Stalemate. Draw.".to_string(),
            Status::Draw => "Draw.".to_string(),
        };
        writeln!(self.session.output, "{ending}")?;
        Ok(Flow::Stop)
    }

    fn computer_turn(&mut self) -> io::Result<Flow> {
        let (m, who) = self.computer_move()?;
        let san = self.chess.san(&m);
        writeln!(self.session.output, "{who} plays {san}")?;
        self.play_move(&m, san);
        Ok(Flow::Continue)
    }

    /// The computer's move and who made it: the agent's name, or the engine (also when the agent fails).
    fn computer_move(&mut self) -> io::Result<(Move, &'static str)> {
        if let Some(agent) = self.agent
            && let Some(m) = self.agent_move(agent)?
        {
            return Ok((m, agent.spec.name));
        }
        #[expect(clippy::expect_used, reason = "turn() asks for a move only while the status is Playing")]
        let m = engine::best_move(&mut self.chess, self.depth, &mut *self.session.pick)
            .expect("a game in progress has a legal move");
        Ok((m, ENGINE_NAME))
    }

    fn agent_move(&mut self, agent: &Agent) -> io::Result<Option<Move>> {
        writeln!(self.session.output, "{} is thinking...", agent.spec.name)?;
        let prompt = agents::prompt(&mut self.chess, &self.san_history);
        let mut last_reply = String::new();
        for _ in 0..AGENT_ATTEMPTS {
            match (self.session.ask_agent)(agent, &prompt) {
                Ok(reply) => {
                    if let Some(m) = agents::parse_move(&reply, &mut self.chess) {
                        return Ok(Some(m));
                    }
                    last_reply = reply;
                }
                Err(error) => last_reply = error.to_string(),
            }
        }
        let snippet = snippet(&last_reply);
        writeln!(
            self.session.output,
            "{} did not answer with a legal move ({snippet}); the engine plays instead.",
            agent.spec.id
        )?;
        Ok(None)
    }

    fn play_move(&mut self, m: &Move, san: String) {
        self.chess.push(m);
        self.san_history.push(san);
    }

    fn take_back(&mut self) {
        self.chess.pop();
        self.san_history.pop();
    }

    fn human_turn(&mut self) -> io::Result<Flow> {
        let check = if self.chess.in_check() { " (check)" } else { "" };
        let question = format!("{} to move{check}> ", side_name(self.chess.white_to_move()));
        let Some(input) = read_answer(&mut self.session, &question)? else { return Ok(Flow::Stop) };
        match input.as_str() {
            "" => {}
            "quit" | "exit" => return Ok(Flow::Stop),
            "about" => writeln!(self.session.output, "{ABOUT}")?,
            "help" => writeln!(self.session.output, "{HELP}")?,
            "moves" => {
                let moves = self.chess.moves();
                let sans: Vec<String> = moves.iter().map(|m| self.chess.san(m)).collect();
                writeln!(self.session.output, "{}", sans.join(", "))?;
            }
            "undo" => self.undo_turn()?,
            text => match self.chess.find_move(text) {
                Some(m) => {
                    let san = self.chess.san(&m);
                    self.play_move(&m, san);
                }
                None => writeln!(self.session.output, "Not a legal move: {text}. Type 'moves' to list them.")?,
            },
        }
        Ok(Flow::Continue)
    }

    /// Takes back the computer's reply and the human's move before it. When the computer opened and that is the
    /// only move, it is taken back alone and the computer moves again (ports/SPEC.md).
    fn undo_turn(&mut self) -> io::Result<()> {
        if self.chess.ply() == 0 {
            return writeln!(self.session.output, "Nothing to undo.");
        }
        for _ in 0..PLIES_PER_TURN.min(self.chess.ply()) {
            self.take_back();
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
