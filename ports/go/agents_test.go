package main

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestAgentPromptIsTheSpecText(t *testing.T) {
	want := "You are playing chess as White in a game against a human. Do not use any tools.\n" +
		"Position (FEN): " + StartFEN + "\nMoves so far: (none)\n" +
		"Legal moves: Nc3, Na3, Nh3, Nf3, a3, a4, b3, b4, c3, c4, d3, d4, e3, e4, f3, f4, g3, g4, h3, h4\n" +
		"Reply with exactly one line: MOVE: <one move copied from the legal moves list>"
	// Moves are listed in generation order (square a1 upward), matching src/chess.js.
	if got := AgentPrompt(mustLoad(t, StartFEN), nil); got != want {
		t.Fatalf("prompt:\n%s", got)
	}
}

func TestAgentPromptNamesBlackAndTheHistory(t *testing.T) {
	c := mustLoad(t, StartFEN)
	playMoves(t, c, "e4")
	got := AgentPrompt(c, []string{"e4"})
	for _, want := range []string{"as Black in a game", "\nMoves so far: e4\n", "\nLegal moves: a6, a5, b6, "} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
}

func TestAgentArgvIsTheSpecTable(t *testing.T) {
	want := map[string][]string{
		"claude": {"-p", "PROMPT", "--output-format", "text"},
		"codex":  {"exec", "PROMPT"},
		"gemini": {"-p", "PROMPT"},
	}
	for _, s := range Agents {
		if got := s.Args("PROMPT"); !slices.Equal(got, want[s.ID]) {
			t.Errorf("%s: got %q want %q", s.ID, got, want[s.ID])
		}
	}
}

func TestParseAgentMove(t *testing.T) {
	cases := []struct{ name, reply, uci string }{
		{"plain", "MOVE: e4", "e2e4"},
		{"colour codes", "\x1b[2mauto mode\x1b[0m\nMOVE: e4", "e2e4"},
		{"private and intermediate CSI bytes", "\x1b[?25lMOVE: \x1b[1 qe4", "e2e4"},
		{"OSC title after the move", "MOVE: e4\x1b]0;agent\x07", "e2e4"},
		{"OSC ended by ST", "\x1b]8;;https://x\x1b\\MOVE: e4", "e2e4"},
		{"bold", "MOVE: **Nf3**", "g1f3"},
		{"code and full stop", "MOVE: `d4`.", "d2d4"},
		{"first claim wins", "Thinking...\nMOVE: g1f3\nMOVE: e4", "g1f3"},
		{"lower case", "move: c4", "c2c4"},
		{"title case", "Move: Nc3", "b1c3"},
		{"no space", "MOVE:Nc3", "b1c3"},
		{"illegal", "MOVE: Ke9", ""},
		{"no claim", "I play e4", ""},
		{"an error message", "You've hit your weekly limit", ""},
		{"claim without a move", "MOVE:", ""},
		{"annotation", "MOVE: e4!", ""},
		{"a control character before the move", "MOVE:\x07e4", "e2e4"},
		{"a parameter byte past 9 and ;", "MOVE: \x1b[<0;1;2Me4", "e2e4"},
		{"the shared hostile reply", hostileReply, "e2e4"},
		{"a no-break space after the claim", "MOVE:\u00a0e4", "e2e4"},
		{"an ideographic space after the claim", "MOVE:\u3000e4", "e2e4"},
		{"a no-break space ending the move", "MOVE: e4\u00a0please", "e2e4"},
		{"a byte order mark, which is no space, inside the move", "MOVE: \ufeffe4", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m, ok := ParseAgentMove(mustLoad(t, StartFEN), tc.reply)
			if got := moveText(m, ok); got != tc.uci {
				t.Fatalf("%q: got %q want %q", tc.reply, got, tc.uci)
			}
		})
	}
}

// invalidUTF8 holds one ill-formed sequence of each kind the suites share: a truncated four-byte sequence, an
// encoded surrogate, an overlong NUL, a byte UTF-8 never uses, truncated three- and four-byte sequences, lead
// bytes followed by a continuation byte out of their range (F4, E0), and a lead byte at the end.
const (
	invalidUTF8         = "a\xf0\x9f\x98b\xed\xa0\x80c\xc0\x80d\xffe\xe1\x80f\xf4\x90g\xf1\x80\x80h\xe0\x80i\xc2"
	invalidUTF8Replaced = "a\uFFFDb\uFFFD\uFFFD\uFFFDc\uFFFD\uFFFDd\uFFFDe\uFFFD" +
		"f\uFFFD\uFFFDg\uFFFDh\uFFFD\uFFFDi\uFFFD"
)

// hostileReply is the reply every suite and evals/ share: a title-setting OSC, alternate-screen and clear-screen
// CSIs, an 8-bit CSI, BEL characters and a private-mode CSI inside the move itself.
const hostileReply = "\x1b]0;pwned title\x07 hello \x1b[?1049h\x1b[2J \u009b31m bell\x07 MOVE: \x1b[?25he4"

func TestFallbackNote(t *testing.T) {
	cases := []struct{ name, out, snippet string }{
		{"spaces collapse", "I  resign\n", "I resign"},
		{"colour codes go", "\x1b[31mlimit\x1b[0m reached", "limit reached"},
		{"terminal reset loses its escape", "\x1bcI resign", "cI resign"},
		{"other control characters become spaces", "a\x07b\x00c\u009bd", "a b c d"},
		{"invalid UTF-8 is replaced", "a\xffb", "a\uFFFDb"},
		{"one replacement per maximal invalid subsequence", invalidUTF8, invalidUTF8Replaced},
		{"quoted up to 120 runes", strings.Repeat("é", 300), strings.Repeat("é", 120)},
		{"empty", "", ""},
		{"the shared hostile reply", hostileReply, "hello 31m bell MOVE: e4"},
		{"a run of mixed Unicode spaces collapses to one space", "a\u00a0 \u3000b", "a b"},
		{"every Unicode White_Space character is a space", "a\u1680\u2000\u2005\u200a\u2028\u2029\u202f\u205fb", "a b"},
		{"a byte order mark and a zero-width space are not", "a\ufeff\u200bb", "a\ufeff\u200bb"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			want := "claude did not answer with a legal move (" + tc.snippet + "); the engine plays instead."
			if got := fallbackNote("claude", tc.out); got != want {
				t.Fatalf("got  %q\nwant %q", got, want)
			}
		})
	}
}

// The attempt timeout, the pipe grace and the output cap are the values ports/SPEC.md gives.
func TestAgentLimitsAreTheSpecValues(t *testing.T) {
	if agentTimeout != 120*time.Second {
		t.Errorf("attempt timeout %v", agentTimeout)
	}
	if want := (agentLimits{pipeGrace: 2 * time.Second, outputBytes: 1 << 20}); defaultAgentLimits != want {
		t.Errorf("limits %+v, want %+v", defaultAgentLimits, want)
	}
}

func TestAgentLineAndState(t *testing.T) {
	cases := []struct {
		name  string
		agent Agent
		line  string
	}{
		{"missing", Agent{Spec: Agents[1]}, "codex missing -"},
		{"installed", Agent{Spec: Agents[1], Path: "/bin/codex"}, "codex installed /bin/codex"},
		{"ready", Agent{Spec: Agents[2], Path: "/bin/gemini", Ready: true}, "gemini ready /bin/gemini"},
		{"ready and active", Agent{Spec: Agents[0], Path: "/bin/claude", Ready: true, Active: true},
			"claude ready active /bin/claude"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.agent.Line(); got != tc.line {
				t.Fatalf("got %q want %q", got, tc.line)
			}
		})
	}
}

// installFile creates an executable file name in dir and returns its path.
func installFile(t *testing.T, dir, name string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte("stub"), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func envOf(vars map[string]string) func(string) string {
	return func(k string) string { return vars[k] }
}

func TestDetectAgents(t *testing.T) {
	bin, home := t.TempDir(), t.TempDir()
	claude := installFile(t, bin, agentBinaryNames("claude")[0])
	codex := installFile(t, bin, agentBinaryNames("codex")[0])
	if err := os.MkdirAll(filepath.Join(home, ".codex", "auth.json"), 0o700); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name string
		env  map[string]string
		home string
		want []string
	}{
		{"nothing on PATH", map[string]string{}, home,
			[]string{"claude missing -", "codex missing -", "gemini missing -"}},
		{"installed, ready through a home marker", map[string]string{"PATH": bin}, home,
			[]string{"claude installed " + claude, "codex ready " + codex, "gemini missing -"}},
		{"ready through an env marker", map[string]string{"PATH": bin, "ANTHROPIC_API_KEY": "set"}, home,
			[]string{"claude ready " + claude, "codex ready " + codex, "gemini missing -"}},
		{"an empty env marker does not count", map[string]string{"PATH": bin, "ANTHROPIC_API_KEY": ""}, home,
			[]string{"claude installed " + claude, "codex ready " + codex, "gemini missing -"}},
		{"no home: only env markers", map[string]string{"PATH": bin}, "",
			[]string{"claude installed " + claude, "codex installed " + codex, "gemini missing -"}},
		{"the agent we run inside sorts first", map[string]string{"PATH": bin, "CLAUDECODE": "1"}, home,
			[]string{"claude installed active " + claude, "codex ready " + codex, "gemini missing -"}},
		{"a missing agent can be active", map[string]string{"CLAUDECODE": "1"}, home,
			[]string{"claude missing active -", "codex missing -", "gemini missing -"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var got []string
			for _, a := range detectAgents(envOf(tc.env), tc.home) {
				got = append(got, a.Line())
			}
			if !slices.Equal(got, tc.want) {
				t.Fatalf("got  %q\nwant %q", got, tc.want)
			}
		})
	}
}

func TestDetectAgentsPutsTheActiveAgentFirst(t *testing.T) {
	saved := Agents
	Agents = []AgentSpec{saved[1], saved[0]}
	t.Cleanup(func() { Agents = saved })
	var got []string
	for _, a := range detectAgents(envOf(map[string]string{"CLAUDECODE": "1"}), "") {
		got = append(got, a.Spec.ID)
	}
	if want := []string{"claude", "codex"}; !slices.Equal(got, want) {
		t.Fatalf("got %q want %q", got, want)
	}
}

// A home that is empty or relative must not turn the auth markers into paths in the working directory.
func TestDetectAgentsWithoutAnAbsoluteHomeIgnoresTheWorkingDirectory(t *testing.T) {
	bin, project := t.TempDir(), t.TempDir()
	installFile(t, bin, agentBinaryNames("claude")[0])
	if err := os.Mkdir(filepath.Join(project, ".claude"), 0o700); err != nil {
		t.Fatal(err)
	}
	chdir(t, project)
	for _, home := range []string{"", "."} {
		if a := detectAgents(envOf(map[string]string{"PATH": bin}), home)[0]; a.Ready {
			t.Fatalf("with home %q, a .claude folder in the working directory made claude ready", home)
		}
	}
}

func chdir(t *testing.T, dir string) {
	t.Helper()
	wd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(dir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.Chdir(wd); err != nil {
			t.Fatal(err)
		}
	})
}

func TestDetectAgentsReadsTheProcessEnvironment(t *testing.T) {
	noAgents(t)
	bin := t.TempDir()
	path := installFile(t, bin, agentBinaryNames("gemini")[0])
	t.Setenv("PATH", bin)
	t.Setenv("GEMINI_API_KEY", "set")
	if got := DetectAgents()[2].Line(); got != "gemini ready "+path {
		t.Fatalf("got %q", got)
	}
}

func TestDetectAgentsWithoutAHomeDirectory(t *testing.T) {
	noAgents(t)
	setHome(t, "")
	for _, a := range DetectAgents() {
		if a.State() != "missing" {
			t.Fatalf("got %q", a.Line())
		}
	}
}

// ports/SPEC.md: the home folder is HOME, else USERPROFILE, on every OS. os.UserHomeDir reads only one of them.
func TestDetectAgentsTakesTheHomeFolderFromHomeElseUserProfile(t *testing.T) {
	signedIn, empty := t.TempDir(), t.TempDir()
	installFile(t, signedIn, ".gemini")
	for _, tc := range []struct {
		name, home, userProfile, want string
	}{
		{"HOME wins over USERPROFILE", signedIn, empty, "ready"},
		{"HOME wins even when USERPROFILE is signed in", empty, signedIn, "installed"},
		{"an empty HOME falls back to USERPROFILE", "", signedIn, "ready"},
		{"a relative HOME hides a signed-in USERPROFILE", "relative", signedIn, "installed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			noAgents(t)
			bin := t.TempDir()
			installFile(t, bin, agentBinaryNames("gemini")[0])
			t.Setenv("PATH", bin)
			t.Setenv("HOME", tc.home)
			t.Setenv("USERPROFILE", tc.userProfile)
			if got := DetectAgents()[2].State(); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestFindOnPathUsesOnlyAbsoluteEntriesInOrder(t *testing.T) {
	first, second := t.TempDir(), t.TempDir()
	name := agentBinaryNames("claude")[0]
	want := installFile(t, second, name)
	if err := os.Mkdir(filepath.Join(first, name), 0o755); err != nil { // a directory is not a binary
		t.Fatal(err)
	}
	chdir(t, second)
	searchPath := strings.Join([]string{"", ".", first, second}, string(os.PathListSeparator))
	if got := lookBin("claude", searchPath); got != want {
		t.Fatalf("got %q want %q", got, want)
	}
	if got := lookBin("claude", "."); got != "" {
		t.Fatalf("a relative entry was searched: %q", got)
	}
}

// npm .cmd shims run as `node <target>`, never through cmd.exe (ports/SPEC.md).
const npmShim = "@ECHO off\r\nSET dp0=%~dp0\r\n" +
	"\"%_prog%\"  \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n"

func TestCommandFor(t *testing.T) {
	nodeDir := t.TempDir()
	node := installFile(t, nodeDir, nodeExecutable)
	shim := filepath.Join("C:", "npm", "codex.cmd")
	target := filepath.Join(filepath.Dir(shim), `node_modules\@openai\codex\bin\codex.js`)
	prompt := "line1\nline2 <x>"
	cases := []struct {
		name, path, shimText, searchPath string
		readErr                          error
		wantName                         string
		wantArgs                         []string
		wantErr                          string
	}{
		{name: "native binary runs as is", path: "/bin/claude",
			wantName: "/bin/claude", wantArgs: []string{"exec", prompt}},
		{name: "npm shim runs its target with node", path: shim, shimText: npmShim, searchPath: nodeDir,
			wantName: node, wantArgs: []string{target, "exec", prompt}},
		{name: "upper-case .BAT shim", path: filepath.Join("C:", "npm", "codex.BAT"),
			shimText: npmShim, searchPath: nodeDir,
			wantName: node, wantArgs: []string{target, "exec", prompt}},
		{name: "other batch files are refused by file name", path: filepath.Join("C:", "tools", "claude.bat"),
			shimText: "echo hi",
			wantErr:  "claude.bat is a batch file gnomus chess cannot run safely; install the CLI's native binary"},
		{name: "unreadable shim is refused", path: shim, readErr: errors.New("denied"),
			wantErr: "codex.cmd is a batch file"},
		{name: "node must be on PATH", path: shim, shimText: npmShim, searchPath: t.TempDir(),
			wantErr: "node is not on PATH"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			read := func(string) (string, error) { return tc.shimText, tc.readErr }
			name, args, err := commandFor(tc.path, []string{"exec", prompt}, read, tc.searchPath)
			if tc.wantErr != "" {
				if err == nil || !strings.HasPrefix(err.Error(), tc.wantErr) {
					t.Fatalf("want an error starting %q, got %v", tc.wantErr, err)
				}
				return
			}
			if err != nil || name != tc.wantName || !slices.Equal(args, tc.wantArgs) {
				t.Fatalf("got %q %q %v", name, args, err)
			}
		})
	}
}

func TestAgentEnvDropsOnlyInsideMarkers(t *testing.T) {
	got := agentEnv([]string{"CLAUDECODE=1", "PATH=/bin", "CLAUDECODE_X=2", "XCLAUDECODE=3"})
	if want := []string{"PATH=/bin", "CLAUDECODE_X=2", "XCLAUDECODE=3"}; !slices.Equal(got, want) {
		t.Fatalf("got %q want %q", got, want)
	}
}

func TestCappedBufferKeepsTheFirstBytesAndOverflowsOnce(t *testing.T) {
	overflows := 0
	b := &cappedBuffer{limit: 5, overflow: func() { overflows++ }}
	for _, chunk := range []string{"abc", "de", "fgh", "ij"} {
		if n, err := b.Write([]byte(chunk)); n != len(chunk) || err != nil {
			t.Fatalf("Write(%q) = %d, %v", chunk, n, err)
		}
	}
	if b.String() != "abcde" || !b.overflowed || overflows != 1 {
		t.Fatalf("kept %q, overflowed %v, %d overflow calls", b.String(), b.overflowed, overflows)
	}
}

// The agent runs in an empty temp folder without the inside marker, gets the prompt as one argument,
// and a prompt echoed on stderr is not read as its answer.
func TestAskAgentRunsInAFreshFolderAndPutsStdoutFirst(t *testing.T) {
	a, log := fakeAgent(t, "reply", "MOVE: e4\n")
	t.Setenv(fakeStderrEnv, "MOVE: <one move copied from the legal moves list>\n")
	t.Setenv("CLAUDECODE", "1")
	wd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	out, err := AskAgent(context.Background(), a, "line1\nline2")
	if err != nil || out != "MOVE: e4\nMOVE: <one move copied from the legal moves list>\n" {
		t.Fatalf("got %q, %v", out, err)
	}
	call := readCalls(t, log)[0]
	if call.Dir == wd || call.Entries != 0 || call.Inside != "" {
		t.Fatalf("agent ran in %q with %d entries and CLAUDECODE=%q (test folder %q)",
			call.Dir, call.Entries, call.Inside, wd)
	}
	if want := []string{"-p", "line1\nline2", "--output-format", "text"}; !slices.Equal(call.Args, want) {
		t.Fatalf("argv %q want %q", call.Args, want)
	}
	if _, err := os.Stat(call.Dir); !os.IsNotExist(err) {
		t.Fatalf("the agent folder %s was not removed: %v", call.Dir, err)
	}
}

// ports/SPEC.md: each stream is decoded on its own, so a character cannot begin on stdout and end on stderr.
func TestAskAgentDecodesStdoutAndStderrEachOnItsOwn(t *testing.T) {
	a, _ := fakeAgent(t, "reply", "e4b8")
	t.Setenv(fakeStderrEnv, "ad")
	t.Setenv(fakeHexEnv, "1")
	if out, err := AskAgent(context.Background(), a, "p"); out != "\ufffd\ufffd" || err != nil {
		t.Fatalf("got %q, %v", out, err)
	}
}

func TestAskAgentTimesOutAndDiscardsTheOutput(t *testing.T) {
	a, _ := fakeAgent(t, "hang", "MOVE: e4")
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	if out, err := AskAgent(ctx, a, "p"); out != "" || !errors.Is(err, errAgentTimeout) || err.Error() != "timed out" {
		t.Fatalf("got %q, %v want %v", out, err, errAgentTimeout)
	}
}

func TestAskAgentReportsAFailedStartByFileName(t *testing.T) {
	a := Agent{Spec: Agents[0], Path: filepath.Join(t.TempDir(), "gone")}
	out, err := AskAgent(context.Background(), a, "p")
	if err == nil || out != "" || !strings.HasPrefix(err.Error(), "could not start gone: ") {
		t.Fatalf("got %q, %v", out, err)
	}
}

func TestStartFailureKeepsTheFileNameAndTheSystemReason(t *testing.T) {
	reason := errors.New("permission denied")
	cases := []struct {
		name string
		err  error
	}{
		{"a path error loses its path", &fs.PathError{Op: "fork/exec", Path: "/opt/tools/claude", Err: reason}},
		{"any other error is kept whole", reason},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := startFailure(filepath.Join("opt", "tools", "claude"), tc.err)
			if err.Error() != "could not start claude: permission denied" || !errors.Is(err, reason) {
				t.Fatalf("got %v", err)
			}
		})
	}
}

func TestAskAgentReadsTheOutputOfAnAgentThatExitsWithAnErrorStatus(t *testing.T) {
	a, _ := fakeAgent(t, "reply", "MOVE: e4")
	t.Setenv(fakeExitEnv, "3")
	if out, err := AskAgent(context.Background(), a, "p"); out != "MOVE: e4" || err != nil {
		t.Fatalf("got %q, %v", out, err)
	}
}

// The agent exits while a child it started still holds stdout: after the pipe grace, what arrived is the answer.
func TestAskAgentKeepsWhatArrivedWhenAChildHoldsThePipes(t *testing.T) {
	a, _ := fakeAgent(t, "reply", "MOVE: e4")
	orphanedFakeChild(t)
	started := time.Now()
	done := make(chan askResult, 1)
	go func() {
		limits := agentLimits{pipeGrace: 100 * time.Millisecond, outputBytes: 1 << 20}
		out, err := askAgent(context.Background(), a, "p", limits)
		done <- askResult{out, err}
	}()
	select {
	case r := <-done:
		if r.out != "MOVE: e4" || r.err != nil {
			t.Fatalf("got %q, %v", r.out, r.err)
		}
	case <-time.After(time.Minute):
		t.Fatal("the agent's child kept the call waiting on its pipes")
	}
	if elapsed := time.Since(started); elapsed > 10*time.Second {
		t.Fatalf("took %v", elapsed)
	}
}

// The deadline passes during the pipe grace of an agent that has already exited: the answer still stands.
func TestAskAgentThatExitsJustBeforeTheDeadlineKeepsItsAnswerThroughTheGrace(t *testing.T) {
	a, _ := fakeAgent(t, "reply", "MOVE: e4")
	orphanedFakeChild(t)
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	limits := agentLimits{pipeGrace: 3 * time.Second, outputBytes: 1 << 20}
	if out, err := askAgent(ctx, a, "p", limits); out != "MOVE: e4" || err != nil {
		t.Fatalf("got %q, %v", out, err)
	}
}

type askResult struct {
	out string
	err error
}

func TestAskAgentReportsARefusedBatchFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "claude.bat")
	if err := os.WriteFile(path, []byte("echo hi"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := AskAgent(context.Background(), Agent{Spec: Agents[0], Path: path}, "p")
	if err == nil || !strings.Contains(err.Error(), "batch file") {
		t.Fatalf("got %v", err)
	}
}

func TestAskAgentReportsAMissingTempFolder(t *testing.T) {
	a, _ := fakeAgent(t, "reply", "MOVE: e4")
	missing := filepath.Join(t.TempDir(), "gone")
	t.Setenv("TMPDIR", missing)
	t.Setenv("TMP", missing)
	t.Setenv("TEMP", missing)
	if _, err := AskAgent(context.Background(), a, "p"); err == nil || !strings.Contains(err.Error(), "agent folder") {
		t.Fatalf("got %v", err)
	}
}

// A runaway agent is stopped at the output limit, together with any child holding its pipes: with an
// hour of pipe grace, only killing the whole process tree lets the call return, so the child is never released.
func TestAskAgentStopsAtTheOutputLimitAndKillsTheProcessTree(t *testing.T) {
	limits := agentLimits{pipeGrace: time.Hour, outputBytes: 4}
	a, _ := fakeAgent(t, "hang", "MOVE: e4")
	t.Setenv(fakeChildEnv, filepath.Join(t.TempDir(), "never-released"))
	done := make(chan askResult, 1)
	go func() {
		out, err := askAgent(context.Background(), a, "p", limits)
		done <- askResult{out, err}
	}()
	select {
	case r := <-done:
		if r.out != "" || !errors.Is(r.err, errAgentOutputLimit) || r.err.Error() != "output over 1 MiB" {
			t.Fatalf("got %q, %v", r.out, r.err)
		}
	case <-time.After(time.Minute):
		t.Fatal("the agent's child kept the call waiting on its pipes")
	}
}

func TestAgentMoveAsksAgainThenGivesUp(t *testing.T) {
	a, log := fakeAgent(t, "reply", "I resign")
	if m, ok, out := AgentMove(a, mustLoad(t, StartFEN), nil); ok || out != "I resign" {
		t.Fatalf("got %s %v %q", UCI(m), ok, out)
	}
	if calls := readCalls(t, log); len(calls) != 2 {
		t.Fatalf("asked %d times, want 2", len(calls))
	}
}

func TestAgentMoveReportsTheReasonOfAFailedRun(t *testing.T) {
	a := Agent{Spec: Agents[0], Path: filepath.Join(t.TempDir(), "gone")}
	if _, ok, out := AgentMove(a, mustLoad(t, StartFEN), nil); ok || !strings.HasPrefix(out, "could not start gone: ") {
		t.Fatalf("got %v %q", ok, out)
	}
}

func TestAgentMoveCountsAFailedRunAndNeverReadsItsReasonForAMove(t *testing.T) {
	calls := 0
	ask := func(context.Context, Agent, string) (string, error) {
		calls++
		return "", errors.New("could not start codex: MOVE: e4")
	}
	if _, ok, out := agentMove(Agent{Spec: Agents[1]}, mustLoad(t, StartFEN), nil, ask); ok || calls != 2 ||
		out != "could not start codex: MOVE: e4" {
		t.Fatalf("got %v %q after %d calls", ok, out, calls)
	}
}

func TestAgentMoveRetriesAFailedRun(t *testing.T) {
	calls := 0
	ask := func(context.Context, Agent, string) (string, error) {
		calls++
		if calls == 1 {
			return "", errAgentOutputLimit
		}
		return "MOVE: e4", nil
	}
	if m, ok, _ := agentMove(Agent{Spec: Agents[1]}, mustLoad(t, StartFEN), nil, ask); !ok || UCI(m) != "e2e4" {
		t.Fatalf("got %s %v", UCI(m), ok)
	}
}

func TestAgentMoveAcceptsTheFirstLegalAnswer(t *testing.T) {
	a, log := fakeAgent(t, "reply", "MOVE: Nf3")
	m, ok, _ := AgentMove(a, mustLoad(t, StartFEN), nil)
	if !ok || UCI(m) != "g1f3" || len(readCalls(t, log)) != 1 {
		t.Fatalf("got %s %v", UCI(m), ok)
	}
}
