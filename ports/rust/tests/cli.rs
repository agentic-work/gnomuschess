//! End-to-end checks of the gnomuschess binary against the ports/SPEC.md text contract.
//!
//! Agents are fake scripts on a private PATH (a shell script on Unix, an npm-style `.cmd` shim plus a JS
//! file on Windows); no real AI agent CLI is ever run.

use std::ffi::{OsStr, OsString};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};

const ABOUT: &str = "gnomus chess - https://github.com/agentic-work/gnomuschess
  https://gnomus.ai - What do you want to make?
";
const NO_AGENT: &str = "No AI coding agent CLI found (Claude Code, Codex CLI or Gemini CLI)";
const BACK_RANK_MATE: &str = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1";
const USAGE_EXIT: i32 = 2;

/// A private HOME whose `bin` folder is the only PATH entry for agents; removed on drop.
struct Sandbox(PathBuf);

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Run {
    code: i32,
    stdout: String,
    stderr: String,
}

impl Sandbox {
    fn new() -> Sandbox {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("gnomuschess-cli-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        Sandbox(dir)
    }

    /// Installs a signed-in fake agent `bin` that prints `reply` and exits.
    fn with_agent(self, bin: &str, reply: &str) -> Sandbox {
        let dir = self.0.join("bin");
        std::fs::write(dir.join(format!("{bin}.reply")), format!("{reply}\n")).unwrap();
        install_fake_agent(&dir, bin);
        // `~/.<bin>/auth.json` is an auth marker for every agent in the SPEC table.
        let auth = self.0.join(format!(".{bin}"));
        std::fs::create_dir_all(&auth).unwrap();
        std::fs::write(auth.join("auth.json"), "{}").unwrap();
        self
    }

    fn run<S: AsRef<OsStr>>(&self, args: &[S], stdin: &str) -> Run {
        self.run_with_stdout(args, stdin, Stdio::piped())
    }

    fn run_with_stdout<S: AsRef<OsStr>>(&self, args: &[S], stdin: &str, stdout: Stdio) -> Run {
        let mut path = vec![self.0.join("bin")];
        path.extend(node_dir());
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_gnomuschess"));
        cmd.args(args)
            .env_clear()
            .env("PATH", std::env::join_paths(path).unwrap())
            .env("HOME", &self.0)
            .stdin(Stdio::piped())
            .stdout(stdout)
            .stderr(Stdio::piped());
        // Coverage output, Windows process start-up and the agent work folder need these; none marks an agent as
        // signed in.
        for key in ["LLVM_PROFILE_FILE", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR"] {
            if let Some(v) = std::env::var_os(key) {
                cmd.env(key, v);
            }
        }
        let mut child = cmd.spawn().unwrap();
        // A run that ends before reading its input (a usage error) closes the pipe first: that is no failure.
        match child.stdin.take().unwrap().write_all(stdin.as_bytes()) {
            Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => {}
            written => written.unwrap(),
        }
        let out = child.wait_with_output().unwrap();
        Run {
            code: out.status.code().unwrap(),
            stdout: String::from_utf8(out.stdout).unwrap().replace("\r\n", "\n"),
            stderr: String::from_utf8(out.stderr).unwrap(),
        }
    }
}

#[cfg(unix)]
fn install_fake_agent(dir: &Path, bin: &str) {
    use std::os::unix::fs::PermissionsExt;
    let script = dir.join(bin);
    // Shell builtins only: PATH holds just the sandbox and node, so `cat` and `dirname` are not on it.
    let body =
        format!("#!/bin/sh\nwhile IFS= read -r line; do printf '%s\\n' \"$line\"; done < \"${{0%/*}}/{bin}.reply\"\n");
    std::fs::write(&script, body).unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(windows)]
fn install_fake_agent(dir: &Path, bin: &str) {
    let shim = format!("@ECHO off\r\n\"%_prog%\" \"%dp0%\\{bin}.cjs\" %*\r\n");
    std::fs::write(dir.join(format!("{bin}.cmd")), shim).unwrap();
    let js = format!("process.stdout.write(require('fs').readFileSync(__dirname + '/{bin}.reply'));\n");
    std::fs::write(dir.join(format!("{bin}.cjs")), js).unwrap();
}

/// The folder holding the test machine's `node`, which runs npm shims on Windows.
fn node_dir() -> Option<PathBuf> {
    let node = if cfg!(windows) { "node.exe" } else { "node" };
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path).find(|d| d.is_absolute() && d.join(node).is_file())
}

fn lines_equal(out: &str, want: &str) -> usize {
    out.lines().filter(|l| *l == want).count()
}

#[test]
fn about_flag_prints_the_exact_about_text() {
    let run = Sandbox::new().run(&["--about"], "");
    assert_eq!((run.code, run.stdout.as_str()), (0, ABOUT));
}

#[test]
fn perft_prints_only_the_node_count() {
    let run = Sandbox::new().run(&["--perft", "3"], "");
    assert_eq!((run.code, run.stdout.as_str()), (0, "8902\n"));
}

#[test]
fn perft_and_bestmove_accept_an_unquoted_fen_split_over_several_arguments() {
    let run = Sandbox::new().run(&["--perft", "2", "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8", "w", "-", "-", "0", "1"], "");
    assert_eq!((run.code, run.stdout.as_str()), (0, "191\n"));
    let run = Sandbox::new().run(&["--bestmove", "1", "6k1/5ppp/8/8/8/8/5PPP/R5K1", "w", "-", "-", "0", "1"], "");
    assert_eq!((run.code, run.stdout.as_str()), (0, "a1a8\n"));
}

#[test]
fn bestmove_finds_the_back_rank_mate_every_time() {
    let sandbox = Sandbox::new();
    for depth in ["1", "2", "3"] {
        for _ in 0..20 {
            let run = sandbox.run(&["--bestmove", depth, BACK_RANK_MATE], "");
            assert_eq!(run.stdout, "a1a8\n", "depth {depth}");
        }
    }
}

#[test]
fn bestmove_prints_none_when_there_is_no_legal_move() {
    let run = Sandbox::new().run(&["--bestmove", "2", "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"], "");
    assert_eq!((run.code, run.stdout.as_str()), (0, "(none)\n"));
}

#[test]
fn bad_fen_prints_only_the_pinned_line_on_stderr_with_exit_2() {
    let perft_then_a_stray_word = &["--perft", "1", BACK_RANK_MATE, "extra"][..];
    let bestmove_then_a_stray_word = &["--bestmove", "1", BACK_RANK_MATE, "extra"][..];
    for args in [
        &["--perft", "1", "8/8/8 w - -"][..],
        &["--bestmove", "1", "e4"],
        perft_then_a_stray_word,
        bestmove_then_a_stray_word,
    ] {
        let run = Sandbox::new().run(args, "");
        let got = (run.code, run.stdout.as_str(), run.stderr.as_str());
        assert_eq!(got, (USAGE_EXIT, "", "gnomuschess: bad FEN\n"), "{args:?}");
    }
}

/// An argument the platform cannot decode as Unicode: invalid UTF-8 on Unix, a lone surrogate on Windows.
#[cfg(unix)]
fn not_unicode() -> OsString {
    use std::os::unix::ffi::OsStringExt;
    OsString::from_vec(vec![0xff])
}

#[cfg(windows)]
fn not_unicode() -> OsString {
    use std::os::windows::ffi::OsStringExt;
    OsString::from_wide(&[0xD800])
}

#[test]
fn an_argument_that_is_not_unicode_is_decoded_lossily_and_refused_with_exit_2() {
    for (args, complaint) in [
        (vec![OsString::from("--perft"), OsString::from("1"), not_unicode()], "bad FEN"),
        (vec![OsString::from("--opponent"), not_unicode()], "unknown opponent \"\u{fffd}\""),
    ] {
        let run = Sandbox::new().run(&args, "quit\n");
        assert_eq!(run.code, USAGE_EXIT, "{args:?}: {}", run.stderr);
        assert!(run.stderr.contains(complaint), "{args:?}: {}", run.stderr);
    }
}

#[test]
fn malformed_arguments_are_usage_errors() {
    let cases: [&[&str]; 13] = [
        &["--perft"],
        &["--perft", "0"],
        &["--perft", "2x"],
        &["--perft", "-1"],
        &["--bestmove", "2"],
        &["--bestmove", "x", BACK_RANK_MATE],
        &["--depth", "0"],
        &["--depth", "6"],
        &["--depth", "deep"],
        &["--color", "red"],
        &["--color"],
        &["--opponent"],
        &["--fast"],
    ];
    for args in cases {
        let run = Sandbox::new().run(args, "quit\n");
        assert_eq!(run.code, USAGE_EXIT, "{args:?}: {}", run.stdout);
        assert!(run.stderr.contains("usage: gnomuschess"), "{args:?}: {}", run.stderr);
    }
}

#[test]
fn help_flag_prints_usage_and_succeeds() {
    let run = Sandbox::new().run(&["--help"], "");
    assert_eq!(run.code, 0);
    assert!(run.stdout.starts_with("usage: gnomuschess"), "{}", run.stdout);
}

#[test]
fn agents_flag_lists_every_agent_and_the_no_agent_hint() {
    let run = Sandbox::new().run(&["--agents"], "");
    assert_eq!(run.stdout, format!("claude missing -\ncodex missing -\ngemini missing -\n{NO_AGENT}\n"));
}

#[test]
fn agents_flag_shows_an_installed_signed_in_agent_as_ready() {
    let sandbox = Sandbox::new().with_agent("codex", "MOVE: e5");
    let run = sandbox.run(&["--agents"], "");
    let codex = run.stdout.lines().find(|l| l.starts_with("codex ")).unwrap();
    assert!(codex.starts_with("codex ready ") && codex.contains("codex"), "{}", run.stdout);
    assert!(!run.stdout.contains(NO_AGENT), "{}", run.stdout);
}

#[test]
fn game_start_prints_the_no_agent_hint_and_banner() {
    let run = Sandbox::new().run(&["--opponent", "engine"], "about\nhelp\nquit\n");
    assert_eq!(lines_equal(&run.stdout, NO_AGENT), 1, "{}", run.stdout);
    let banner = run.stdout.lines().find(|l| l.contains("against Gnomus engine")).unwrap();
    assert!(banner.starts_with("You are White") && banner.ends_with("Type 'about' for more."), "{banner}");
    assert!(run.stdout.contains(ABOUT), "{}", run.stdout);
    assert!(run.stdout.lines().any(|l| l.contains("Commands:") && l.contains("about")), "{}", run.stdout);
}

#[test]
fn game_start_omits_the_hint_when_an_agent_is_installed() {
    let run = Sandbox::new().with_agent("codex", "MOVE: e5").run(&["--opponent", "engine"], "quit\n");
    assert!(!run.stdout.contains(NO_AGENT), "{}", run.stdout);
}

#[test]
fn engine_moves_are_announced_as_gnomus_engine() {
    let run = Sandbox::new().run(&["--opponent", "engine", "--color", "b", "--depth", "1"], "quit\n");
    assert!(run.stdout.lines().any(|l| l.starts_with("Gnomus engine plays ")), "{}", run.stdout);
}

#[test]
fn agent_move_is_announced_with_the_agent_display_name() {
    let run = Sandbox::new().with_agent("claude", "move: e5").run(&["--opponent", "claude"], "e4\nquit\n");
    assert_eq!(lines_equal(&run.stdout, "Claude Code plays e5"), 1, "{}", run.stdout);
}

#[test]
fn failing_agent_gets_one_thinking_line_then_the_fallback_line_then_the_engine() {
    let run = Sandbox::new()
        .with_agent("gemini", "I am out of quota")
        .run(&["--opponent", "gemini", "--depth", "1"], "e4\nquit\n");
    let lines: Vec<&str> = run.stdout.lines().collect();
    assert_eq!(lines_equal(&run.stdout, "Gemini CLI is thinking..."), 1, "{}", run.stdout);
    let fallback = "gemini did not answer with a legal move (I am out of quota); the engine plays instead.";
    let at = lines.iter().position(|l| *l == fallback).unwrap_or_else(|| panic!("{}", run.stdout));
    assert!(lines[at + 1].starts_with("Gnomus engine plays "), "{}", run.stdout);
}

#[test]
fn an_unwritable_stdout_is_reported_with_exit_1() {
    // A pipe nobody reads (ports/SPEC.md: "a closed pipe, a full disk"). Not a read-only file: on Unix the standard
    // library treats EBADF on stdout as success by design, so that would test the library, not the program.
    let sandbox = Sandbox::new();
    for (args, stdin) in [(&["--about"][..], ""), (&["--opponent", "engine"], "quit\n")] {
        let (reader, writer) = std::io::pipe().unwrap();
        drop(reader);
        let run = sandbox.run_with_stdout(args, stdin, Stdio::from(writer));
        assert_eq!(run.code, 1, "{args:?}");
        assert!(run.stderr.starts_with("gnomuschess: "), "{args:?}: {}", run.stderr);
    }
}

#[test]
fn naming_a_missing_agent_exits_2() {
    let run = Sandbox::new().run(&["--opponent", "claude"], "quit\n");
    assert_eq!(run.code, USAGE_EXIT);
    assert!(run.stderr.contains("claude is not installed"), "{}", run.stderr);
}

#[test]
fn naming_an_unknown_or_empty_opponent_exits_2() {
    for (opponent, message) in [("deep-blue", "unknown opponent \"deep-blue\""), ("", "unknown opponent \"\"")] {
        let run = Sandbox::new().run(&["--opponent", opponent], "quit\n");
        assert_eq!(run.code, USAGE_EXIT, "{opponent:?}");
        assert!(run.stderr.contains(message), "{}", run.stderr);
    }
}
