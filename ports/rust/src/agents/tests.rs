use super::*;
use crate::chess::START;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::AtomicU32;

/// A temp folder removed on drop.
struct TempDir(PathBuf);

impl TempDir {
    fn new() -> TempDir {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("gnomus-agents-test-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }

    fn file(&self, name: &str, text: &str) -> PathBuf {
        let path = self.0.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, text).unwrap();
        path
    }

    /// A file that counts as an executable on this platform.
    fn executable(&self, name: &str) -> PathBuf {
        let path = self.file(name, "");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        path
    }

    fn search(&self, windows: bool) -> SearchPath {
        SearchPath::new(Some(self.0.as_os_str()), windows)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn agent(path: Option<PathBuf>, ready: bool, active: bool) -> Agent {
    Agent { spec: &SPECS[0], path, ready, active }
}

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(ToString::to_string).collect()
}

fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<OsString> + use<> {
    let map: HashMap<String, OsString> = pairs.iter().map(|(k, v)| ((*k).to_string(), OsString::from(v))).collect();
    move |key| map.get(key).cloned()
}

// ---------- Status lines ----------

#[test]
fn agent_lines_follow_the_spec_format() {
    let path = PathBuf::from("/opt/bin/claude");
    for (agent, line) in [
        (agent(None, false, false), "claude missing -".to_string()),
        (agent(Some(path.clone()), false, false), format!("claude installed {}", path.display())),
        (agent(Some(path.clone()), true, false), format!("claude ready {}", path.display())),
        (agent(Some(path.clone()), true, true), format!("claude ready active {}", path.display())),
    ] {
        assert_eq!(agent.line(), line);
    }
}

#[test]
fn all_missing_only_when_no_agent_has_a_path() {
    assert!(all_missing(&[agent(None, false, false), agent(None, false, true)]));
    assert!(!all_missing(&[agent(None, false, false), agent(Some(PathBuf::from("/x")), false, false)]));
}

// ---------- Search path ----------

#[test]
fn search_path_keeps_only_absolute_entries_in_order() {
    let first = TempDir::new();
    let second = TempDir::new();
    let path = std::env::join_paths([first.0.as_path(), Path::new("relative/bin"), Path::new(""), second.0.as_path()])
        .unwrap();
    let search = SearchPath::new(Some(&path), false);
    assert_eq!(search.dirs, [first.0.clone(), second.0.clone()]);
    assert_eq!(SearchPath::new(None, false).dirs, Vec::<PathBuf>::new());
}

#[test]
fn windows_names_are_tried_exe_cmd_bat_and_never_bare_in_each_directory() {
    let dir = TempDir::new();
    dir.executable("claude");
    assert_eq!(dir.search(true).agent("claude"), None, "Windows cannot run a file without an extension");
    let bat = dir.executable("claude.bat");
    assert_eq!(dir.search(true).agent("claude"), Some(bat));
    let cmd = dir.executable("claude.cmd");
    assert_eq!(dir.search(true).agent("claude"), Some(cmd));
    let exe = dir.executable("claude.exe");
    assert_eq!(dir.search(true).agent("claude"), Some(exe));
}

#[test]
fn posix_names_are_bare() {
    let dir = TempDir::new();
    dir.executable("codex.exe");
    assert_eq!(dir.search(false).agent("codex"), None);
    let bare = dir.executable("codex");
    assert_eq!(dir.search(false).agent("codex"), Some(bare));
}

#[test]
fn an_earlier_directory_wins() {
    let first = TempDir::new();
    let second = TempDir::new();
    second.executable("gemini");
    let wanted = first.executable("gemini");
    let path = std::env::join_paths([&first.0, &second.0]).unwrap();
    assert_eq!(SearchPath::new(Some(&path), false).agent("gemini"), Some(wanted));
}

#[test]
fn directories_are_not_binaries() {
    let dir = TempDir::new();
    std::fs::create_dir(dir.0.join("claude")).unwrap();
    assert_eq!(dir.search(false).agent("claude"), None);
}

#[cfg(unix)]
#[test]
fn files_without_an_execute_bit_are_skipped() {
    let dir = TempDir::new();
    dir.file("claude", "#!/bin/sh\n");
    assert_eq!(dir.search(false).agent("claude"), None);
}

#[test]
fn node_on_windows_is_only_node_exe() {
    let dir = TempDir::new();
    dir.executable("node.cmd");
    dir.executable("node");
    assert_eq!(dir.search(true).node(), None, "node.cmd would run through cmd.exe");
    let exe = dir.executable("node.exe");
    assert_eq!(dir.search(true).node(), Some(exe));
    assert_eq!(dir.search(false).node(), Some(dir.0.join("node")));
}

// ---------- Detection ----------

#[test]
fn detection_reports_missing_installed_and_ready_agents() {
    let dir = TempDir::new();
    dir.executable("bin/claude");
    dir.executable("bin/codex");
    let search = SearchPath::new(Some(dir.0.join("bin").as_os_str()), false);
    let found = detect(&search, &env(&[("OPENAI_API_KEY", "sk-test")]));
    let status: Vec<(&str, &str)> = found.iter().map(|a| (a.spec.id, a.status())).collect();
    assert_eq!(status, [("claude", "installed"), ("codex", "ready"), ("gemini", "missing")]);
}

#[test]
fn every_auth_marker_signs_an_agent_in() {
    for (bin, home_marker, key) in [
        ("claude", ".claude.json", "ANTHROPIC_API_KEY"),
        ("claude", ".claude/settings.json", "ANTHROPIC_API_KEY"),
        ("codex", ".codex/auth.json", "OPENAI_API_KEY"),
        ("gemini", ".gemini/settings.json", "GEMINI_API_KEY"),
    ] {
        let dir = TempDir::new();
        dir.executable(&format!("bin/{bin}"));
        let search = SearchPath::new(Some(dir.0.join("bin").as_os_str()), false);
        let ready = |var: &dyn Fn(&str) -> Option<OsString>| {
            detect(&search, var).into_iter().find(|a| a.spec.id == bin).is_some_and(|a| a.ready)
        };
        let home = dir.0.join("home");
        let home = home.to_str().unwrap();
        assert!(!ready(&env(&[("HOME", home)])), "{bin}: no marker yet");
        assert!(!ready(&env(&[(key, "")])), "{bin}: an empty key is not a sign-in");
        assert!(ready(&env(&[(key, "secret")])), "{bin}: {key}");
        dir.file(&format!("home/{home_marker}"), "{}");
        assert!(ready(&env(&[("HOME", home)])), "{bin}: ~/{home_marker}");
        assert!(ready(&env(&[("USERPROFILE", home)])), "{bin}: USERPROFILE stands in for HOME");
    }
}

#[test]
fn a_home_folder_that_is_empty_or_relative_finds_no_auth_marker() {
    let dir = TempDir::new();
    dir.executable("bin/claude");
    dir.file(".claude.json", "{}");
    let search = SearchPath::new(Some(dir.0.join("bin").as_os_str()), false);
    for home in ["", "."] {
        let found = detect(&search, &env(&[("HOME", home), ("USERPROFILE", home)]));
        assert_eq!(found[0].status(), "installed", "HOME={home:?}");
    }
}

#[test]
fn an_empty_home_falls_back_to_userprofile() {
    let dir = TempDir::new();
    dir.executable("bin/claude");
    dir.file("home/.claude.json", "{}");
    let search = SearchPath::new(Some(dir.0.join("bin").as_os_str()), false);
    let home = dir.0.join("home");
    let found = detect(&search, &env(&[("HOME", ""), ("USERPROFILE", home.to_str().unwrap())]));
    assert_eq!(found[0].status(), "ready");
}

#[test]
fn an_agent_without_a_binary_is_never_ready() {
    let found = detect(&SearchPath::new(None, false), &env(&[("ANTHROPIC_API_KEY", "secret")]));
    assert!(found.iter().all(|a| !a.ready && a.path.is_none()));
}

#[test]
fn the_agent_we_run_inside_is_listed_first_and_active() {
    let found = detect(&SearchPath::new(None, false), &env(&[("CLAUDECODE", "1")]));
    assert_eq!((found[0].spec.id, found[0].active), ("claude", true));
    let ids: Vec<&str> = detect(&SearchPath::new(None, false), &env(&[])).iter().map(|a| a.spec.id).collect();
    assert_eq!(ids, ["claude", "codex", "gemini"]);
    let empty_marker = detect(&SearchPath::new(None, false), &env(&[("CLAUDECODE", "")]));
    assert!(empty_marker.iter().all(|a| !a.active), "an empty marker is not set");
}

// ---------- Prompt and reply parsing ----------

#[test]
fn prompt_is_the_exact_spec_text() {
    let mut chess = Chess::new(START).unwrap();
    assert_eq!(
        prompt(&mut chess, &[]),
        "You are playing chess as White in a game against a human. Do not use any tools.\n\
         Position (FEN): rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1\n\
         Moves so far: (none)\n\
         Legal moves: Nc3, Na3, Nh3, Nf3, a3, a4, b3, b4, c3, c4, d3, d4, e3, e4, f3, f4, g3, g4, h3, h4\n\
         Reply with exactly one line: MOVE: <one move copied from the legal moves list>"
    );
    let mut after = Chess::new("rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2").unwrap();
    let text = prompt(&mut after, &strings(&["e4", "e5"]));
    assert!(text.contains("\nMoves so far: e4 e5\n"), "{text}");
    let mut black = Chess::new("4k3/8/8/8/8/8/8/4K3 b - - 0 1").unwrap();
    assert!(prompt(&mut black, &[]).starts_with("You are playing chess as Black "));
}

/// The hostile reply every suite and evals/ share: a title-setting OSC, alternate-screen and clear-screen CSIs, an
/// 8-bit CSI, BEL characters and a private-mode CSI inside the move itself.
const HOSTILE: &str = "\x1b]0;pwned title\x07 hello \x1b[?1049h\x1b[2J \u{9b}31m bell\x07 MOVE: \x1b[?25he4";

#[test]
fn cleaning_drops_escape_sequences_and_turns_control_characters_into_spaces() {
    for (raw, clean) in [
        (HOSTILE, " hello   31m bell  MOVE: e4"),
        ("plain caf\u{e9}", "plain caf\u{e9}"),
        ("\x1b[2mdim\x1b[0m", "dim"),
        ("\x1b[38;5;196mred\x1b[m", "red"),
        ("\x1b]8;;https://x\x1b\\link\x1b]8;;\x1b\\", "link"),
        ("a\x1bb", "a b"),
        ("unterminated \x1b[12", "unterminated  [12"),
        ("osc\x1b]0;never ended", "osc"),
        ("trailing \x1b", "trailing  "),
        ("tab\tnew\nline\x7f", "tab new line "),
        ("a\u{a0}\u{1680}\u{2000}\u{2005}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}b", "a          b"),
        ("a\u{feff}\u{200b}b", "a\u{feff}\u{200b}b"),
    ] {
        assert_eq!(clean_output(raw), clean, "{raw:?}");
    }
}

#[test]
fn a_move_behind_a_private_mode_sequence_is_read() {
    assert_eq!(parse_move(HOSTILE, &mut Chess::start()).map(|m| m.uci()), Some("e2e4".to_string()));
}

#[test]
fn parse_move_reads_the_first_move_marker_in_any_case() {
    let mut chess = Chess::new("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1").unwrap();
    for (reply, uci) in [
        ("\x1b[2mauto mode\x1b[0m\nMOVE: e5", Some("e7e5")),
        ("MOVE: **Nf6**", Some("g8f6")),
        ("MOVE: `c7c5`.", Some("c7c5")),
        ("I pick\nmove:  Nc6", Some("b8c6")),
        ("Move:d5", Some("d7d5")),
        ("MOVE: \x1b[1me6\x1b[0m", Some("e7e6")),
        ("MOVE: e5\nMOVE: d5", Some("e7e5")),
        ("MOVE:\u{a0}e5", Some("e7e5")),
        ("MOVE:\u{3000}e5", Some("e7e5")),
        ("MOVE: e5\u{a0}please", Some("e7e5")),
        ("MOVE: \u{feff}e5", None),
        ("MOVE: Ke9", None),
        ("MOVE:", None),
        ("MOVE: Nf6!", None),
        ("You've hit your weekly limit", None),
        ("", None),
    ] {
        assert_eq!(parse_move(reply, &mut chess).map(|m| m.uci()).as_deref(), uci, "{reply:?}");
    }
}

// ---------- npm shims ----------

const NPM_SHIM: &str =
    "@ECHO off\r\nSET dp0=%~dp0\r\n\"%_prog%\"  \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n";

fn no_read(_: &Path) -> io::Result<String> {
    panic!("a native binary is never read")
}

#[test]
fn a_native_binary_runs_as_is() {
    let (program, args) = command_for(Path::new("/bin/claude"), strings(&["-p", "x"]), &no_read, &|| None).unwrap();
    assert_eq!((program, args), (PathBuf::from("/bin/claude"), strings(&["-p", "x"])));
}

#[test]
fn an_npm_shim_runs_its_js_target_with_node() {
    let shim = Path::new("C:").join("npm").join("codex.cmd");
    let node = PathBuf::from("/usr/bin/node");
    let args = strings(&["exec", "line1\nline2 <x>"]);
    let (program, command_args) =
        command_for(&shim, args, &|_| Ok(NPM_SHIM.to_string()), &|| Some(node.clone())).unwrap();
    let target = shim.parent().unwrap().join("node_modules\\@openai\\codex\\bin\\codex.js");
    assert_eq!(program, node);
    assert_eq!(command_args, [target.display().to_string(), "exec".to_string(), "line1\nline2 <x>".to_string()]);
}

#[test]
fn shim_targets_match_any_case_and_every_script_extension() {
    for (text, target) in [
        ("\"%~DP0%\\gemini\\index.MJS\" %*", Some("gemini\\index.MJS")),
        ("\"%dp0%\\a.cjs\"", Some("a.cjs")),
        ("\"%dp0%\\b.js\"", Some("b.js")),
        ("\"%dp0%\\.js\"", None),
        ("\"%dp0%\\tool.exe\" \"%dp0%\\later.js\"", Some("later.js")),
        ("\"%dp0%\\unterminated.js", None),
        ("\"C:\\abs\\x.js\"", None),
        ("echo hi", None),
    ] {
        assert_eq!(shim_target(text), target, "{text}");
    }
}

#[test]
fn shims_fail_clearly() {
    let bat = Path::new("C:/tools/claude.bat");
    let node = || Some(PathBuf::from("node"));
    let not_a_shim = command_for(bat, vec![], &|_| Ok("echo hi".to_string()), &node).unwrap_err();
    assert!(matches!(not_a_shim, AgentError::UnsafeBatchFile(ref p) if p == bat), "{not_a_shim}");
    let unreadable = command_for(bat, vec![], &|_| Err(io::ErrorKind::PermissionDenied.into()), &node).unwrap_err();
    assert!(matches!(unreadable, AgentError::UnsafeBatchFile(ref p) if p == bat), "{unreadable}");
    let no_node = command_for(bat, vec![], &|_| Ok(NPM_SHIM.to_string()), &|| None).unwrap_err();
    assert!(matches!(no_node, AgentError::NodeMissing), "{no_node}");
}

#[test]
fn agent_errors_explain_themselves_and_keep_their_cause() {
    let cause = || io::Error::from(io::ErrorKind::PermissionDenied);
    let shim = PathBuf::from("C:/npm/codex.cmd");
    for (error, text, has_source) in [
        (AgentError::NotInstalled, "not installed".to_string(), false),
        (
            AgentError::UnsafeBatchFile(shim),
            "codex.cmd is a batch file gnomus chess cannot run safely; install the CLI's native binary".to_string(),
            false,
        ),
        (AgentError::NodeMissing, "node is not on PATH, so the npm shim cannot run".to_string(), false),
        (AgentError::WorkFolder(cause()), format!("could not create a work folder: {}", cause()), true),
        (AgentError::Start("claude".to_string(), cause()), format!("could not start claude: {}", cause()), true),
        (AgentError::NoPipes, "could not capture the output".to_string(), false),
        (AgentError::Wait(cause()), format!("could not wait for the exit: {}", cause()), true),
        (AgentError::TimedOut, "timed out".to_string(), false),
        (AgentError::OutputOverCap, "output over 1 MiB".to_string(), false),
    ] {
        assert_eq!(error.to_string(), text);
        assert_eq!(std::error::Error::source(&error).is_some(), has_source, "{text}");
    }
}

#[test]
fn batch_extensions_are_matched_without_case() {
    for (path, batch) in
        [("a.cmd", true), ("a.CMD", true), ("a.Bat", true), ("a.exe", false), ("cmd", false), ("a.cmdx", false)]
    {
        assert_eq!(is_batch_file(Path::new(path)), batch, "{path}");
    }
}

// ---------- Running an agent ----------

#[test]
fn agent_command_passes_argv_and_folder_and_drops_inside_markers() {
    let dir = TempDir::new();
    let command = agent_command(Path::new("agent"), &strings(&["-p", "a\nb"]), &dir.0);
    let args: Vec<&OsStr> = command.get_args().collect();
    assert_eq!(args, [OsStr::new("-p"), OsStr::new("a\nb")]);
    assert_eq!(command.get_current_dir(), Some(dir.0.as_path()));
    let removed: Vec<&OsStr> = command.get_envs().filter(|(_, value)| value.is_none()).map(|(key, _)| key).collect();
    assert_eq!(removed, [OsStr::new("CLAUDECODE")]);
}

#[test]
fn run_folders_are_fresh_and_removed_on_drop() {
    let parent = TempDir::new();
    let first = RunDir::new_in(&parent.0).unwrap();
    let second = RunDir::new_in(&parent.0).unwrap();
    assert_ne!(first.0, second.0);
    assert_eq!(std::fs::read_dir(&first.0).unwrap().count(), 0);
    let path = first.0.clone();
    drop(first);
    assert!(!path.exists());
    let missing_parent = RunDir::new_in(&parent.0.join("missing")).err().unwrap();
    assert!(matches!(missing_parent, AgentError::WorkFolder(_)), "{missing_parent}");
}

#[cfg(windows)]
#[test]
fn taskkill_comes_from_system_root_or_c_windows_when_it_is_not_absolute() {
    let cases = [
        (Some(r"D:\Win"), r"D:\Win\System32\taskkill.exe"),
        (Some(r"\\host\share\Win"), r"\\host\share\Win\System32\taskkill.exe"),
        (None, r"C:\Windows\System32\taskkill.exe"),
        (Some(""), r"C:\Windows\System32\taskkill.exe"),
        (Some("Windows"), r"C:\Windows\System32\taskkill.exe"),
        (Some(r"System32\.."), r"C:\Windows\System32\taskkill.exe"),
        (Some(r"\Windows"), r"C:\Windows\System32\taskkill.exe"),
        (Some("D:Windows"), r"C:\Windows\System32\taskkill.exe"),
    ];
    for (system_root, expected) in cases {
        assert_eq!(taskkill_path(system_root.map(OsString::from)), Path::new(expected), "{system_root:?}");
    }
}

#[test]
fn default_limits_match_the_spec_and_the_web_bridge() {
    let limits = Limits::default();
    assert_eq!(
        (limits.timeout, limits.output_bytes, limits.pipe_grace),
        (Duration::from_secs(120), 1_048_576, Duration::from_secs(2))
    );
}

/// An npm-style shim in `dir` whose JS target is `script`; it runs on every OS through `node`.
fn fake_agent(dir: &TempDir, script: &str) -> Agent {
    dir.file("fake.cjs", script);
    let shim = dir.file("fake.cmd", "@ECHO off\r\n\"%_prog%\" \"%dp0%\\fake.cjs\" %*\r\n");
    agent(Some(shim), true, false)
}

fn host_search() -> SearchPath {
    let search = SearchPath::from_env();
    assert!(search.node().is_some(), "these tests run fake agents with the node on PATH");
    search
}

const ECHO_AGENT: &str = "const fs = require('fs');
process.stdout.write(JSON.stringify(process.argv.slice(2)) + '\\n');
process.stdout.write(process.cwd() + '\\n');
process.stdout.write('inside=' + (process.env.CLAUDECODE ?? '') + ' stdin=' + fs.readFileSync(0).length + '\\n');
process.stderr.write('from stderr');
";

#[test]
fn ask_runs_the_agent_with_one_prompt_argument_in_a_fresh_folder() {
    let dir = TempDir::new();
    let fake = fake_agent(&dir, ECHO_AGENT);
    let prompt = "first line\nsecond <line> & | %PATH% \"quoted\"";
    let output = ask(&fake, prompt, &host_search(), Limits::default()).unwrap();
    let lines: Vec<&str> = output.lines().collect();
    assert_eq!(lines[0], r#"["-p","first line\nsecond <line> & | %PATH% \"quoted\"","--output-format","text"]"#);
    let folder = Path::new(lines[1]);
    assert!(folder.file_name().unwrap().to_string_lossy().starts_with("gnomus-agent-"), "{output}");
    assert!(!folder.exists(), "the work folder is removed afterwards");
    assert_eq!(lines[2], "inside= stdin=0");
    assert_eq!(lines[3], "from stderr", "stdout comes first, then stderr");
}

#[test]
fn ask_keeps_exactly_the_cap_of_each_stream() {
    let dir = TempDir::new();
    let fake = fake_agent(&dir, "process.stdout.write('o'.repeat(1000)); process.stderr.write('e'.repeat(1000));");
    let limits = Limits { output_bytes: 1000, ..Limits::default() };
    let output = ask(&fake, "p", &host_search(), limits).unwrap();
    assert_eq!(output, "o".repeat(1000) + &"e".repeat(1000));
}

#[test]
fn ask_fails_and_stops_the_agent_at_once_when_a_stream_passes_the_cap() {
    let dir = TempDir::new();
    let fake = fake_agent(&dir, "process.stdout.write('o'.repeat(1001)); setInterval(() => {}, 1000);");
    let limits = Limits { output_bytes: 1000, ..Limits::default() };
    let started = Instant::now();
    let error = ask(&fake, "p", &host_search(), limits).unwrap_err();
    assert!(matches!(error, AgentError::OutputOverCap), "{error}");
    assert!(started.elapsed() < Duration::from_secs(30), "took {:?}: the agent was not stopped", started.elapsed());
}

#[test]
fn ask_reads_the_output_of_an_agent_that_exits_with_an_error_status() {
    let dir = TempDir::new();
    let fake = fake_agent(&dir, "process.stdout.write('MOVE: e4'); process.exitCode = 3;");
    assert_eq!(ask(&fake, "p", &host_search(), Limits::default()).unwrap(), "MOVE: e4");
}

#[test]
fn ask_keeps_what_arrived_when_a_child_of_the_agent_holds_the_pipes() {
    const LINGER: &str = "const { spawn } = require('child_process');
spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'inherit', detached: true }).unref();
process.stdout.write('MOVE: e4');
";
    let dir = TempDir::new();
    let fake = fake_agent(&dir, LINGER);
    let limits = Limits { pipe_grace: Duration::from_millis(200), ..Limits::default() };
    let started = Instant::now();
    assert_eq!(ask(&fake, "p", &host_search(), limits).unwrap(), "MOVE: e4");
    assert!(started.elapsed() < Duration::from_secs(10), "took {:?}", started.elapsed());
}

#[test]
fn ask_keeps_what_arrived_when_a_child_of_the_agent_holds_only_stderr() {
    // stdout closes with the agent while stderr stays held: the grace covers the stream still open.
    const LINGER: &str = "const { spawn } = require('child_process');
const stdio = ['ignore', 'ignore', 'inherit'];
spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio, detached: true }).unref();
process.stdout.write('MOVE: e4');
";
    let dir = TempDir::new();
    let fake = fake_agent(&dir, LINGER);
    let limits = Limits { pipe_grace: Duration::from_millis(200), ..Limits::default() };
    let started = Instant::now();
    assert_eq!(ask(&fake, "p", &host_search(), limits).unwrap(), "MOVE: e4");
    assert!(started.elapsed() < Duration::from_secs(10), "took {:?}", started.elapsed());
}

#[test]
fn ask_replaces_each_maximal_invalid_utf8_subsequence_with_one_replacement_character() {
    // A truncated four-byte sequence, an encoded surrogate, an overlong NUL, a byte UTF-8 never uses, truncated
    // three- and four-byte sequences, lead bytes with a continuation out of their range, and a lead byte at the end.
    let dir = TempDir::new();
    let fake = fake_agent(
        &dir,
        "process.stdout.write(Buffer.from('61f09f9862eda08063c08064ff65e18066f49067f1808068e08069c2', 'hex'));",
    );
    let output = ask(&fake, "p", &host_search(), Limits::default()).unwrap();
    assert_eq!(output, "a?b???c??d?e?f??g?h??i?".replace('?', "\u{fffd}"));
}

#[test]
fn ask_reports_agents_that_are_missing_or_cannot_start() {
    let missing = ask(&agent(None, false, false), "p", &SearchPath::new(None, false), Limits::default());
    assert!(matches!(missing, Err(AgentError::NotInstalled)), "{missing:?}");
    let dir = TempDir::new();
    let gone = agent(Some(dir.0.join("no-such-agent-binary")), true, false);
    let error = ask(&gone, "p", &SearchPath::new(None, false), Limits::default()).unwrap_err();
    let not_found = |e: &io::Error| e.kind() == io::ErrorKind::NotFound;
    assert!(
        matches!(error, AgentError::Start(ref name, ref e) if name == "no-such-agent-binary" && not_found(e)),
        "{error}"
    );
}

#[test]
fn a_child_that_passes_the_cap_after_the_agent_exited_still_fails_the_run() {
    const LATE: &str = "const { spawn } = require('child_process');
spawn(process.execPath, ['-e', \"setTimeout(() => process.stdout.write('o'.repeat(1001)), 300)\"],
  { stdio: 'inherit', detached: true }).unref();
";
    let dir = TempDir::new();
    let fake = fake_agent(&dir, LATE);
    let limits = Limits { output_bytes: 1000, ..Limits::default() };
    let error = ask(&fake, "p", &host_search(), limits).unwrap_err();
    assert!(matches!(error, AgentError::OutputOverCap), "{error}");
}

/// A pipe that hands out scripted reads, one per call.
struct ScriptedPipe(VecDeque<io::Result<Vec<u8>>>);

impl Read for ScriptedPipe {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let bytes = self.0.pop_front().unwrap_or_else(|| Ok(Vec::new()))?;
        buffer[..bytes.len()].copy_from_slice(&bytes);
        Ok(bytes.len())
    }
}

fn captured(reads: Vec<io::Result<Vec<u8>>>, limit: usize) -> (String, bool) {
    let capture = Capture::start(ScriptedPipe(reads.into()), limit);
    while !capture.finished() {
        thread::sleep(EXIT_POLL_INTERVAL);
    }
    (capture.text(), capture.overflowed())
}

#[test]
fn a_capture_retries_an_interrupted_read() {
    let reads = vec![Ok(b"MOVE".to_vec()), Err(io::ErrorKind::Interrupted.into()), Ok(b": e4".to_vec())];
    assert_eq!(captured(reads, 100), ("MOVE: e4".to_string(), false));
}

#[test]
fn a_capture_ends_at_a_read_error_and_keeps_what_arrived() {
    let reads = vec![Ok(b"MOVE: e4".to_vec()), Err(io::ErrorKind::BrokenPipe.into()), Ok(b" more".to_vec())];
    assert_eq!(captured(reads, 100), ("MOVE: e4".to_string(), false));
}

#[test]
fn a_capture_keeps_exactly_its_limit_and_one_byte_more_overflows() {
    assert_eq!(captured(vec![Ok(b"abcd".to_vec())], 4), ("abcd".to_string(), false));
    assert_eq!(captured(vec![Ok(b"ab".to_vec()), Ok(b"cde".to_vec())], 4), ("abcd".to_string(), true));
}

fn process_alive(search: &SearchPath, pid: &str) -> bool {
    let probe = format!("try {{ process.kill({pid}, 0); }} catch {{ process.exit(1); }}");
    Command::new(search.node().unwrap()).args(["-e", &probe]).status().unwrap().success()
}

#[test]
fn a_timed_out_agent_is_killed_with_the_processes_it_started() {
    const HANG: &str = "const { spawn } = require('child_process');
// Detached on Windows only: there it leaves node's kill-on-close job; on POSIX it would leave the process group.
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'],
  { stdio: 'ignore', detached: process.platform === 'win32' });
require('fs').writeFileSync(process.argv[3], String(child.pid));
setInterval(() => {}, 1000);
";
    let dir = TempDir::new();
    let fake = fake_agent(&dir, HANG);
    let pid_file = dir.0.join("grandchild.pid");
    let search = host_search();
    let limits = Limits { timeout: Duration::from_secs(3), ..Limits::default() };
    let error = ask(&fake, pid_file.to_str().unwrap(), &search, limits).unwrap_err();
    assert!(matches!(error, AgentError::TimedOut), "{error}");
    let pid = std::fs::read_to_string(&pid_file).expect("the agent started its child before the timeout");
    // Killing is asynchronous on some systems: wait a bounded time for the process table to catch up.
    let deadline = Instant::now() + Duration::from_secs(10);
    while process_alive(&search, &pid) && Instant::now() < deadline {
        thread::sleep(EXIT_POLL_INTERVAL);
    }
    assert!(!process_alive(&search, &pid), "grandchild {pid} outlived the timeout");
}
