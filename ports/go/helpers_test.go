// Shared test fixtures. The test binary doubles as the program (GNOMUS_RUN_MAIN) and as a fake agent
// CLI (GNOMUS_FAKE_AGENT), so process tests run the same way on Windows and Unix and never start a
// real agent.
package main

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

const (
	runMainEnv     = "GNOMUS_RUN_MAIN"
	fakeAgentEnv   = "GNOMUS_FAKE_AGENT"   // "reply" or "hang" (reply, then wait to be killed or released)
	fakeReplyEnv   = "GNOMUS_FAKE_REPLY"   // written to stdout
	fakeStderrEnv  = "GNOMUS_FAKE_STDERR"  // written to stderr after stdout
	fakeHexEnv     = "GNOMUS_FAKE_HEX"     // "1": the reply and stderr are hex, for bytes no environment can hold
	fakeLogEnv     = "GNOMUS_FAKE_LOG"     // each call appends one fakeCall line here
	fakeChildEnv   = "GNOMUS_FAKE_CHILD"   // set: first start a hanging child sharing stdout, released by this file
	fakeReleaseEnv = "GNOMUS_FAKE_RELEASE" // a hanging fake ends once this file exists, and reports itself gone
	fakeExitEnv    = "GNOMUS_FAKE_EXIT"    // the exit status, when set
	fakeHangTime   = time.Hour             // long enough that only a kill or a release ends a hanging fake
	fakePollTime   = 20 * time.Millisecond
	fakeGoneWait   = 10 * time.Second
	goneSuffix     = ".gone"
	pidSuffix      = ".pid"
	backRankMate   = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1"
	aboutWant      = aboutText + "\n"
	bannerWhite    = "You are White against Gnomus engine. Type a move (e4, Nf3, e7e8q), 'moves', 'undo', 'help' " +
		"or 'quit'. Type 'about' for more.\n"
	// ports/SPEC.md pins the help line byte for byte.
	specHelp = "Moves: SAN (e4, Nf3, O-O, e8=Q) or UCI (e2e4, e7e8q). Commands: moves, undo, about, help, quit."
)

// fakeCall is what a fake agent saw when it was started.
type fakeCall struct {
	Dir     string
	Entries int
	Inside  string
	Args    []string
}

func TestMain(m *testing.M) {
	switch {
	case os.Getenv(runMainEnv) == "1":
		main()
	case os.Getenv(fakeAgentEnv) != "":
		os.Exit(runFakeAgent())
	}
	os.Exit(m.Run())
}

func runFakeAgent() int {
	if path := os.Getenv(fakeLogEnv); path != "" {
		if err := logFakeCall(path); err != nil {
			fmt.Fprintln(os.Stderr, "fake agent:", err)
			return 1
		}
	}
	if release := os.Getenv(fakeChildEnv); release != "" {
		child := exec.Command(os.Args[0])
		child.Env = append(os.Environ(), fakeAgentEnv+"=hang", fakeChildEnv+"=", fakeReleaseEnv+"="+release,
			fakeLogEnv+"=", fakeReplyEnv+"=")
		child.Stdout = os.Stdout
		if err := child.Start(); err != nil {
			fmt.Fprintln(os.Stderr, "fake agent:", err)
			return 1
		}
		// The test needs the child's PID to see it die with the process group (process_unix_test.go).
		if err := os.WriteFile(release+pidSuffix, []byte(strconv.Itoa(child.Process.Pid)), 0o600); err != nil {
			fmt.Fprintln(os.Stderr, "fake agent:", err)
			return 1
		}
	}
	stdout, stderr, err := fakeOutput()
	if err != nil {
		fmt.Fprintln(os.Stderr, "fake agent:", err)
		return 1
	}
	fmt.Fprint(os.Stdout, stdout)
	fmt.Fprint(os.Stderr, stderr)
	if os.Getenv(fakeAgentEnv) == "hang" {
		if err := hang(os.Getenv(fakeReleaseEnv)); err != nil {
			fmt.Fprintln(os.Stderr, "fake agent:", err)
			return 1
		}
	}
	if code := os.Getenv(fakeExitEnv); code != "" {
		status, err := strconv.Atoi(code)
		if err != nil {
			fmt.Fprintln(os.Stderr, "fake agent:", err)
			return 1
		}
		return status
	}
	return 0
}

// fakeOutput is what the fake agent writes to stdout and stderr. Windows keeps the environment as UTF-16, so bytes
// that are not UTF-8 reach the fake only as hex.
func fakeOutput() (stdout, stderr string, err error) {
	stdout, stderr = os.Getenv(fakeReplyEnv), os.Getenv(fakeStderrEnv)
	if os.Getenv(fakeHexEnv) != "1" {
		return stdout, stderr, nil
	}
	out, outErr := hex.DecodeString(stdout)
	errOut, errErr := hex.DecodeString(stderr)
	return string(out), string(errOut), errors.Join(outErr, errErr)
}

// hang waits for fakeHangTime, or until the release file exists when one is named, and answers a release with
// the gone marker.
func hang(release string) error {
	if release == "" {
		time.Sleep(fakeHangTime)
		return nil
	}
	for deadline := time.Now().Add(fakeHangTime); time.Now().Before(deadline); time.Sleep(fakePollTime) {
		if fileExists(release) {
			return os.WriteFile(release+goneSuffix, nil, 0o600)
		}
	}
	return nil
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// orphanedFakeChild makes the fake agent first start a hanging child that shares its stdout and outlives it, and
// ends that child when the test ends: on Windows nothing can kill a child whose parent has already exited, and a
// child left running would keep the test binary locked. On Unix the pipe grace ends with a kill of the agent's
// process group, so there the child must already be dead (awaitFakeChildEnd).
func orphanedFakeChild(t *testing.T) {
	t.Helper()
	release := filepath.Join(t.TempDir(), "release")
	t.Setenv(fakeChildEnv, release)
	t.Cleanup(func() { releaseFakeChild(t, release) })
}

func releaseFakeChild(t *testing.T, release string) {
	t.Helper()
	if err := os.WriteFile(release, nil, 0o600); err != nil {
		t.Fatalf("release the fake agent's child: %v", err)
	}
	awaitFakeChildEnd(t, release)
}

// awaitGoneMarker waits for a released child to report itself gone.
func awaitGoneMarker(t *testing.T, release string) {
	t.Helper()
	for deadline := time.Now().Add(fakeGoneWait); !fileExists(release + goneSuffix); time.Sleep(fakePollTime) {
		if time.Now().After(deadline) {
			t.Fatalf("the fake agent's child had not reported itself gone %v after its release", fakeGoneWait)
		}
	}
}

func logFakeCall(path string) error {
	dir, err := os.Getwd()
	if err != nil {
		return err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	call := fakeCall{Dir: dir, Entries: len(entries), Inside: os.Getenv("CLAUDECODE"), Args: os.Args[1:]}
	line, err := json.Marshal(call)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(append(line, '\n'))
	return errors.Join(err, f.Close())
}

// fakeAgent configures the fake agent CLI for this test and returns it as the claude opponent,
// with the path of the log its calls go to.
func fakeAgent(t *testing.T, mode, reply string) (Agent, string) {
	t.Helper()
	log := filepath.Join(t.TempDir(), "calls")
	t.Setenv(fakeAgentEnv, mode)
	t.Setenv(fakeReplyEnv, reply)
	t.Setenv(fakeLogEnv, log)
	return Agent{Spec: Agents[0], Path: testBinary(t), Ready: true}, log
}

func testBinary(t *testing.T) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	return exe
}

func readCalls(t *testing.T, log string) []fakeCall {
	t.Helper()
	data, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	var calls []fakeCall
	for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
		var c fakeCall
		if err := json.Unmarshal([]byte(line), &c); err != nil {
			t.Fatalf("log line %q: %v", line, err)
		}
		calls = append(calls, c)
	}
	return calls
}

// installAgent puts a copy of the fake agent on a fresh PATH as the claude binary, signed in through
// a fresh home folder, so detection finds it as ready.
func installAgent(t *testing.T, mode, reply string) string {
	t.Helper()
	_, log := fakeAgent(t, mode, reply)
	bin, home := t.TempDir(), t.TempDir()
	src, err := os.ReadFile(testBinary(t))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, agentBinaryNames("claude")[0]), src, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(home, ".claude"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin)
	setHome(t, home)
	t.Setenv("CLAUDECODE", "")
	return log
}

// noAgents hides every agent CLI so detection reports them all missing; the suite may itself run
// inside an agent, which would otherwise mark claude active.
func noAgents(t *testing.T) {
	t.Helper()
	t.Setenv("PATH", t.TempDir())
	setHome(t, t.TempDir())
	t.Setenv("CLAUDECODE", "")
	for _, s := range Agents {
		for _, e := range s.AuthEnv {
			t.Setenv(e, "")
		}
	}
}

// setHome points the home folder at dir, whichever of HOME and USERPROFILE a port reads.
func setHome(t *testing.T, dir string) {
	t.Helper()
	t.Setenv("HOME", dir)
	t.Setenv("USERPROFILE", dir)
}

func mustLoad(t testing.TB, fen string) *Chess {
	t.Helper()
	c, err := NewChess(fen)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// playMoves applies SAN or UCI moves and fails the test on the first illegal one.
func playMoves(t testing.TB, c *Chess, moves ...string) {
	t.Helper()
	for _, text := range moves {
		m, ok := c.ParseMove(text)
		if !ok {
			t.Fatalf("illegal move %s in %s", text, c.FEN())
		}
		c.Move(m)
	}
}

func firstPick(int) int  { return 0 }
func lastPick(n int) int { return n - 1 }

type runResult struct {
	code           int
	stdout, stderr string
}

func runCLI(stdin string, args ...string) runResult {
	var stdout, stderr bytes.Buffer
	code := run(args, strings.NewReader(stdin), &stdout, &stderr)
	return runResult{code, stdout.String(), stderr.String()}
}

// failingWriter accepts limit bytes and then fails every write, like a closed stdout.
type failingWriter struct{ limit int }

var errClosed = errors.New("stdout closed")

func (w *failingWriter) Write(p []byte) (int, error) {
	if len(p) > w.limit {
		n := w.limit
		w.limit = 0
		return n, errClosed
	}
	w.limit -= len(p)
	return len(p), nil
}

// failingReader returns its text and then an error instead of the end of input.
func failingReader(text string) io.Reader {
	return io.MultiReader(strings.NewReader(text), errReader{})
}

type errReader struct{}

var errInput = errors.New("input device gone")

func (errReader) Read([]byte) (int, error) { return 0, errInput }
