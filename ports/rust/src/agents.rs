//! AI coding agents (Claude Code, Codex CLI, Gemini CLI) as opponents: detection, prompt, headless run
//! and reply parsing.
//!
//! Detection never runs a model. The prompt text and argv match ports/SPEC.md, and the prompt is one argv
//! element: no shell ever sees it.

use crate::chess::{Chess, Move};
use std::ffi::{OsStr, OsString};
use std::fmt;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// How a known agent CLI is found, signed in and run headless.
pub struct Spec {
    /// The `--opponent` id.
    pub id: &'static str,
    /// The display name in `<name> plays <SAN>`.
    pub name: &'static str,
    bin: &'static str,
    args_before_prompt: &'static [&'static str],
    args_after_prompt: &'static [&'static str],
    auth_env: &'static [&'static str],
    auth_home_paths: &'static [&'static str],
    /// Set while this program runs inside that agent.
    inside_env: Option<&'static str>,
}

/// The agents of the ports/SPEC.md table, in its order.
pub const SPECS: [Spec; 3] = [
    Spec {
        id: "claude",
        name: "Claude Code",
        bin: "claude",
        args_before_prompt: &["-p"],
        args_after_prompt: &["--output-format", "text"],
        auth_env: &["ANTHROPIC_API_KEY"],
        auth_home_paths: &[".claude.json", ".claude"],
        inside_env: Some("CLAUDECODE"),
    },
    Spec {
        id: "codex",
        name: "Codex CLI",
        bin: "codex",
        args_before_prompt: &["exec"],
        args_after_prompt: &[],
        auth_env: &["OPENAI_API_KEY"],
        auth_home_paths: &[".codex/auth.json"],
        inside_env: None,
    },
    Spec {
        id: "gemini",
        name: "Gemini CLI",
        bin: "gemini",
        args_before_prompt: &["-p"],
        args_after_prompt: &[],
        auth_env: &["GEMINI_API_KEY"],
        auth_home_paths: &[".gemini"],
        inside_env: None,
    },
];

/// Wall-clock limit for one agent run (ports/SPEC.md).
pub const AGENT_TIMEOUT: Duration = Duration::from_secs(120);
/// Output kept per stream (ports/SPEC.md); one byte more fails the run.
pub const OUTPUT_BYTES_MAX: usize = 1 << 20;
/// How long the pipes may stay open after the agent exits: a grandchild holding them cannot stall the game.
pub const PIPE_GRACE: Duration = Duration::from_secs(2);
const EXIT_POLL_INTERVAL: Duration = Duration::from_millis(50);
const READ_CHUNK_BYTES: usize = 1 << 16;

/// One detected agent.
pub struct Agent {
    /// Which agent this is.
    pub spec: &'static Spec,
    /// The binary, when installed.
    pub path: Option<PathBuf>,
    /// Installed and showing an auth marker.
    pub ready: bool,
    /// This program runs inside this agent.
    pub active: bool,
}

impl Agent {
    /// `missing`, `installed` or `ready`.
    #[must_use]
    pub fn status(&self) -> &'static str {
        match (&self.path, self.ready) {
            (None, _) => "missing",
            (Some(_), false) => "installed",
            (Some(_), true) => "ready",
        }
    }

    /// The `--agents` line: `<id> <status>[ active] <path or ->`.
    #[must_use]
    pub fn line(&self) -> String {
        let active = if self.active { " active" } else { "" };
        let path = self.path.as_ref().map_or_else(|| "-".to_string(), |p| p.display().to_string());
        format!("{} {}{active} {path}", self.spec.id, self.status())
    }
}

/// The absolute `PATH` directories in order. Relative entries are dropped, so a binary planted in the
/// current folder is never picked up.
pub struct SearchPath {
    dirs: Vec<PathBuf>,
    windows: bool,
}

impl SearchPath {
    /// Directories from a `PATH` value, searched with Windows (`.exe`, `.cmd`, `.bat`) or POSIX names.
    #[must_use]
    pub fn new(path: Option<&OsStr>, windows: bool) -> SearchPath {
        let dirs = path.map(|p| std::env::split_paths(p).filter(|d| d.is_absolute()).collect()).unwrap_or_default();
        SearchPath { dirs, windows }
    }

    /// This process's `PATH`, with this platform's names.
    #[must_use]
    pub fn from_env() -> SearchPath {
        SearchPath::new(std::env::var_os("PATH").as_deref(), cfg!(windows))
    }

    fn find(&self, names: &[String]) -> Option<PathBuf> {
        self.dirs.iter().flat_map(|dir| names.iter().map(move |name| dir.join(name))).find(|p| is_executable(p))
    }

    /// An agent binary: on Windows `<bin>.exe`, `<bin>.cmd`, `<bin>.bat` in each directory, never the bare
    /// `<bin>`: Windows cannot run a file without an extension, and npm puts a POSIX shell script there.
    #[must_use]
    pub fn agent(&self, bin: &str) -> Option<PathBuf> {
        let names = if self.windows {
            vec![format!("{bin}.exe"), format!("{bin}.cmd"), format!("{bin}.bat")]
        } else {
            vec![bin.to_string()]
        };
        self.find(&names)
    }

    /// The `node` that runs npm shims. Only `node.exe` on Windows: a `node.cmd` would bring cmd.exe back.
    #[must_use]
    pub fn node(&self) -> Option<PathBuf> {
        self.find(&[if self.windows { "node.exe" } else { "node" }.to_string()])
    }
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    const ANY_EXECUTE_BIT: u32 = 0o111;
    path.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & ANY_EXECUTE_BIT != 0)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}

/// Every known agent, the one this program runs inside first. `var` reads an environment variable.
pub fn detect(search: &SearchPath, var: &dyn Fn(&str) -> Option<OsString>) -> Vec<Agent> {
    let set = |key: &str| var(key).filter(|v| !v.is_empty());
    let is_set = |key: &str| set(key).is_some();
    // Joined to an empty or relative home, a marker would be looked for in the working directory, where a
    // project's own .claude/ folder would pass for a sign-in.
    let home = set("HOME").or_else(|| set("USERPROFILE")).map(PathBuf::from).filter(|h| h.is_absolute());
    let mut agents: Vec<Agent> = SPECS
        .iter()
        .map(|spec| {
            let path = search.agent(spec.bin);
            let signed_in = spec.auth_env.iter().any(|key| is_set(key))
                || home.as_ref().is_some_and(|h| spec.auth_home_paths.iter().any(|p| h.join(p).exists()));
            let active = spec.inside_env.is_some_and(is_set);
            Agent { spec, ready: path.is_some() && signed_in, path, active }
        })
        .collect();
    agents.sort_by_key(|a| !a.active);
    agents
}

/// Whether no agent is installed at all.
#[must_use]
pub fn all_missing(agents: &[Agent]) -> bool {
    agents.iter().all(|a| a.path.is_none())
}

/// The exact prompt of ports/SPEC.md for the side to move.
pub fn prompt(chess: &mut Chess, san_history: &[String]) -> String {
    let moves = chess.moves();
    let legal: Vec<String> = moves.iter().map(|m| chess.san(m)).collect();
    format!(
        "You are playing chess as {} in a game against a human. Do not use any tools.\n\
         Position (FEN): {}\n\
         Moves so far: {}\n\
         Legal moves: {}\n\
         Reply with exactly one line: MOVE: <one move copied from the legal moves list>",
        if chess.white_to_move() { "White" } else { "Black" },
        chess.fen(),
        if san_history.is_empty() { "(none)".to_string() } else { san_history.join(" ") },
        legal.join(", ")
    )
}

const ESC: char = '\x1b';
const BEL: char = '\x07';

/// The length in bytes of the CSI (`ESC [`, parameters `0`-`?`, intermediates ` `-`/`, final `@`-`~`) or OSC
/// (`ESC ]` up to `BEL` or `ESC \`) that `text` starts with, if it starts with one. A CSI without its final byte
/// is no CSI.
fn escape_sequence_len(text: &str) -> Option<usize> {
    if let Some(rest) = text.strip_prefix("\x1b[") {
        let body =
            rest.trim_start_matches(|c| ('0'..='?').contains(&c)).trim_start_matches(|c| (' '..='/').contains(&c));
        let fin = body.chars().next().filter(|c| ('@'..='~').contains(c))?;
        return Some(text.len() - body.len() + fin.len_utf8());
    }
    let rest = text.strip_prefix("\x1b]")?;
    let end = rest.find([BEL, ESC]).unwrap_or(rest.len());
    let tail = &rest[end..];
    let terminator = if tail.starts_with(BEL) {
        1
    } else if tail.starts_with("\x1b\\") {
        2
    } else {
        0
    };
    Some(text.len() - tail.len() + terminator)
}

/// Agent output is hostile (ports/SPEC.md): CSI and OSC sequences go, then every other control character
/// (C0, DEL, C1) and every Unicode space becomes U+0020.
#[must_use]
pub fn clean_output(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(ch) = rest.chars().next() {
        if let Some(len) = escape_sequence_len(rest) {
            rest = &rest[len..];
            continue;
        }
        out.push(if ch.is_control() || ch.is_whitespace() { ' ' } else { ch });
        rest = &rest[ch.len_utf8()..];
    }
    out
}

/// The legal move named after the first `MOVE:` (any case; SAN or UCI), if any.
pub fn parse_move(text: &str, chess: &mut Chess) -> Option<Move> {
    const MARKER: &str = "MOVE:";
    let clean = clean_output(text);
    // ASCII uppercasing keeps byte offsets, so the index is valid in `clean` too.
    let at = clean.to_ascii_uppercase().find(MARKER)?;
    // After cleaning, U+0020 is the only space.
    chess.find_move(clean[at + MARKER.len()..].split(' ').find(|word| !word.is_empty())?)
}

/// The first `"%dp0%\<target>.js"` (or `%~dp0%`, `.cjs`, `.mjs`; any case) in an npm shim.
fn shim_target(text: &str) -> Option<&str> {
    // ASCII lowercasing keeps byte offsets, so indices are valid in `text` too.
    let lower = text.to_ascii_lowercase();
    lower.match_indices('"').find_map(|(quote, _)| {
        let rest = &lower[quote + 1..];
        let prefix = ["%dp0%\\", "%~dp0%\\"].into_iter().find(|p| rest.starts_with(p))?;
        let start = quote + 1 + prefix.len();
        let end = start + lower[start..].find('"')?;
        let target = &lower[start..end];
        let script = [".js", ".cjs", ".mjs"].iter().any(|ext| target.len() > ext.len() && target.ends_with(ext));
        script.then(|| &text[start..end])
    })
}

fn is_batch_file(path: &Path) -> bool {
    path.extension()
        .and_then(OsStr::to_str)
        .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
}

/// Why an attempt failed (ports/SPEC.md): it yields no move, and its message stands in for its output.
#[derive(Debug)]
pub enum AgentError {
    /// The agent has no binary on PATH.
    NotInstalled,
    /// A batch file that is not a readable npm shim: running it would take cmd.exe.
    UnsafeBatchFile(PathBuf),
    /// An npm shim needs `node`, and no `node` is on PATH.
    NodeMissing,
    /// The fresh work folder could not be created.
    WorkFolder(io::Error),
    /// The process, named by its file name, could not be started.
    Start(String, io::Error),
    /// The process started without its output pipes.
    NoPipes,
    /// The process's exit status could not be read.
    Wait(io::Error),
    /// The process ran past the time limit and was killed with its children.
    TimedOut,
    /// The process wrote more than the output cap to a stream and was killed with its children.
    OutputOverCap,
}

/// The base name of a path, for messages that must fit the fallback snippet.
fn file_name(path: &Path) -> String {
    path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned()
}

impl fmt::Display for AgentError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AgentError::NotInstalled => write!(f, "not installed"),
            AgentError::UnsafeBatchFile(path) => write!(
                f,
                "{} is a batch file gnomus chess cannot run safely; install the CLI's native binary",
                file_name(path)
            ),
            AgentError::NodeMissing => write!(f, "node is not on PATH, so the npm shim cannot run"),
            AgentError::WorkFolder(e) => write!(f, "could not create a work folder: {e}"),
            AgentError::Start(name, e) => write!(f, "could not start {name}: {e}"),
            AgentError::NoPipes => write!(f, "could not capture the output"),
            AgentError::Wait(e) => write!(f, "could not wait for the exit: {e}"),
            AgentError::TimedOut => write!(f, "timed out"),
            AgentError::OutputOverCap => write!(f, "output over 1 MiB"),
        }
    }
}

impl std::error::Error for AgentError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            AgentError::WorkFolder(e) | AgentError::Start(_, e) | AgentError::Wait(e) => Some(e),
            AgentError::NotInstalled
            | AgentError::UnsafeBatchFile(_)
            | AgentError::NodeMissing
            | AgentError::NoPipes
            | AgentError::TimedOut
            | AgentError::OutputOverCap => None,
        }
    }
}

/// Program and argv for an agent binary. An npm `.cmd`/`.bat` shim runs its JS target with `node`:
/// cmd.exe would break the multi-line prompt and read `<` `>` as redirection. Other batch files are refused.
///
/// # Errors
/// The shim cannot be read or is not an npm shim (both refused as an unsafe batch file), or no `node` is found.
pub fn command_for(
    path: &Path,
    args: Vec<String>,
    read: &dyn Fn(&Path) -> io::Result<String>,
    node: &dyn Fn() -> Option<PathBuf>,
) -> Result<(PathBuf, Vec<String>), AgentError> {
    if !is_batch_file(path) {
        return Ok((path.to_path_buf(), args));
    }
    let unsafe_batch_file = || AgentError::UnsafeBatchFile(path.to_path_buf());
    let text = read(path).map_err(|_| unsafe_batch_file())?;
    let target = shim_target(&text).ok_or_else(unsafe_batch_file)?;
    let script = path.parent().unwrap_or(Path::new("")).join(target);
    let node = node().ok_or(AgentError::NodeMissing)?;
    Ok((node, std::iter::once(script.display().to_string()).chain(args).collect()))
}

/// A fresh empty folder for one agent run, removed when dropped.
struct RunDir(PathBuf);

impl RunDir {
    fn new_in(parent: &Path) -> Result<RunDir, AgentError> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.subsec_nanos());
        let name = format!("gnomus-agent-{}-{nanos}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
        let dir = parent.join(name);
        std::fs::create_dir(&dir).map_err(AgentError::WorkFolder)?;
        Ok(RunDir(dir))
    }
}

impl Drop for RunDir {
    fn drop(&mut self) {
        // Best effort: a file the agent still holds open (Windows) only leaves an empty temp folder behind.
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The agent process: argv only, stdin closed, in `dir`, without the "inside an agent" markers.
fn agent_command(program: &Path, args: &[String], dir: &Path) -> Command {
    let mut command = Command::new(program);
    command.args(args).current_dir(dir).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for key in SPECS.iter().filter_map(|s| s.inside_env) {
        command.env_remove(key);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Its own process group, so a timeout can stop the agent's children too (see `stop`).
        command.process_group(0);
    }
    command
}

/// One output stream, read on its own thread into a buffer the caller can read at any time: a grandchild that
/// keeps the pipe open must not hide what the agent wrote before it exited.
struct Capture {
    kept: Arc<Mutex<Vec<u8>>>,
    overflowed: Arc<AtomicBool>,
    reader: JoinHandle<()>,
}

impl Capture {
    /// Reads `pipe` until it closes, keeping at most `limit` bytes; one byte more marks the capture as overflowed
    /// and stops reading.
    fn start(mut pipe: impl Read + Send + 'static, limit: usize) -> Capture {
        let kept = Arc::new(Mutex::new(Vec::new()));
        let overflowed = Arc::new(AtomicBool::new(false));
        let (sink, overflow) = (Arc::clone(&kept), Arc::clone(&overflowed));
        let reader = thread::spawn(move || {
            let mut chunk = vec![0; READ_CHUNK_BYTES];
            loop {
                let read = match pipe.read(&mut chunk) {
                    Ok(0) => return,
                    Ok(read) => read,
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    // A read error ends the capture; what arrived before it is still the agent's answer.
                    Err(_) => return,
                };
                let mut bytes = sink.lock().unwrap_or_else(PoisonError::into_inner);
                let room = limit - bytes.len();
                bytes.extend_from_slice(&chunk[..read.min(room)]);
                if read > room {
                    overflow.store(true, Ordering::Relaxed);
                    return;
                }
            }
        });
        Capture { kept, overflowed, reader }
    }

    fn overflowed(&self) -> bool {
        self.overflowed.load(Ordering::Relaxed)
    }

    fn finished(&self) -> bool {
        self.reader.is_finished()
    }

    /// What arrived so far, invalid UTF-8 replaced by U+FFFD per maximal invalid subsequence.
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.kept.lock().unwrap_or_else(PoisonError::into_inner)).into_owned()
    }
}

/// Kills the agent and the processes it started (npm shims, relaunchers), then reaps it.
fn stop(child: &mut Child) {
    kill_descendants(child);
    // Fails only when the agent already exited, which is the outcome wanted.
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(unix)]
fn kill_descendants(child: &Child) {
    // The agent leads its own process group; the shell builtin `kill` reaches the whole group without unsafe FFI.
    // `-s KILL --` is the POSIX form: dash (Ubuntu's /bin/sh) rejects `kill -KILL -- -PGID` and kills nothing.
    // Best effort: `stop` still kills the agent itself if this fails.
    let group = format!("-{}", child.id());
    let _ = Command::new("/bin/sh").args(["-c", "kill -s KILL -- \"$1\"", "sh", &group]).stderr(Stdio::null()).status();
}

/// Kills what is left of the agent's tree after the agent itself has exited and been reaped. Its process group
/// lives on while a member holds the pipes, and the kernel does not reuse a PID still used as a group ID.
#[cfg(unix)]
fn kill_leftovers(child: &Child) {
    kill_descendants(child);
}

/// Nothing on Windows: once the agent has exited, taskkill /T can no longer find what it started, and its PID may
/// already belong to another program (ports/SPEC.md).
#[cfg(windows)]
fn kill_leftovers(_: &Child) {}

/// taskkill from the system folder, never from PATH. A `SystemRoot` that is not absolute counts as `C:\Windows`,
/// so a taskkill.exe in the working directory never runs (ports/SPEC.md).
#[cfg(windows)]
fn taskkill_path(system_root: Option<OsString>) -> PathBuf {
    let root = system_root.map(PathBuf::from).filter(|root| root.is_absolute());
    root.unwrap_or_else(|| PathBuf::from(r"C:\Windows")).join("System32").join("taskkill.exe")
}

#[cfg(windows)]
fn kill_descendants(child: &Child) {
    // Best effort: `stop` still kills the agent itself.
    let taskkill = taskkill_path(std::env::var_os("SystemRoot"));
    let pid = child.id().to_string();
    let _ =
        Command::new(taskkill).args(["/T", "/F", "/PID", &pid]).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

/// Run limits for [`ask`].
#[derive(Clone, Copy)]
pub struct Limits {
    /// Wall-clock limit for the whole run.
    pub timeout: Duration,
    /// Bytes kept from each of stdout and stderr; one byte more fails the run.
    pub output_bytes: usize,
    /// How long children the agent left behind may hold its pipes after it exits.
    pub pipe_grace: Duration,
}

impl Default for Limits {
    fn default() -> Limits {
        Limits { timeout: AGENT_TIMEOUT, output_bytes: OUTPUT_BYTES_MAX, pipe_grace: PIPE_GRACE }
    }
}

/// Runs the agent headless in a fresh empty folder (not the user's project; it still runs with the user's
/// permissions) and returns its stdout followed by its stderr once it exits, whatever its exit status.
///
/// # Errors
/// A failed attempt (ports/SPEC.md): the agent is not installed or cannot start, or it runs past
/// `limits.timeout` or writes more than `limits.output_bytes` to a stream (it is then killed with its children).
pub fn ask(agent: &Agent, prompt: &str, search: &SearchPath, limits: Limits) -> Result<String, AgentError> {
    let path = agent.path.as_ref().ok_or(AgentError::NotInstalled)?;
    let spec = agent.spec;
    let args = spec.args_before_prompt.iter().copied().chain([prompt]).chain(spec.args_after_prompt.iter().copied());
    let read = |p: &Path| std::fs::read(p).map(|bytes| String::from_utf8_lossy(&bytes).into_owned());
    let (program, args) = command_for(path, args.map(String::from).collect(), &read, &|| search.node())?;
    let dir = RunDir::new_in(&std::env::temp_dir())?;
    let mut child =
        agent_command(&program, &args, &dir.0).spawn().map_err(|e| AgentError::Start(file_name(path), e))?;
    let stdout = Capture::start(child.stdout.take().ok_or(AgentError::NoPipes)?, limits.output_bytes);
    let stderr = Capture::start(child.stderr.take().ok_or(AgentError::NoPipes)?, limits.output_bytes);
    let overflowed = || stdout.overflowed() || stderr.overflowed();
    let started = Instant::now();
    while child.try_wait().map_err(AgentError::Wait)?.is_none() {
        if overflowed() {
            stop(&mut child);
            return Err(AgentError::OutputOverCap);
        }
        if started.elapsed() > limits.timeout {
            stop(&mut child);
            return Err(AgentError::TimedOut);
        }
        thread::sleep(EXIT_POLL_INTERVAL);
    }
    let grace_ends = Instant::now() + limits.pipe_grace;
    while !(stdout.finished() && stderr.finished()) && Instant::now() < grace_ends {
        thread::sleep(EXIT_POLL_INTERVAL);
    }
    if !(stdout.finished() && stderr.finished()) {
        kill_leftovers(&child);
    }
    if overflowed() {
        return Err(AgentError::OutputOverCap);
    }
    Ok(stdout.text() + &stderr.text())
}

#[cfg(test)]
mod tests;
