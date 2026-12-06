// AI coding agent opponents: detection (PATH + auth markers, never runs a model), the exact
// prompt, reply parsing and the headless call. Must match the agent table and prompt text in
// ports/SPEC.md byte for byte; the prompt goes as one argv element, never through a shell.
package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type AgentSpec struct {
	ID, Name  string // Name is what the game announces: "<Name> plays <SAN>"
	Bin       string
	Args      func(prompt string) []string
	AuthEnv   []string
	AuthPaths []string // relative to $HOME
	InsideEnv string
}

var Agents = []AgentSpec{
	{"claude", "Claude Code", "claude", func(p string) []string { return []string{"-p", p, "--output-format", "text"} },
		[]string{"ANTHROPIC_API_KEY"}, []string{".claude.json", ".claude"}, "CLAUDECODE"},
	{"codex", "Codex CLI", "codex", func(p string) []string { return []string{"exec", p} },
		[]string{"OPENAI_API_KEY"}, []string{".codex/auth.json"}, ""},
	{"gemini", "Gemini CLI", "gemini", func(p string) []string { return []string{"-p", p} },
		[]string{"GEMINI_API_KEY"}, []string{".gemini"}, ""},
}

const (
	agentTimeout  = 120 * time.Second
	agentAttempts = 2
	// snippetChars is how much of a failed reply the fallback note quotes, in runes.
	snippetChars = 120
)

// agentLimits bounds one headless run.
type agentLimits struct {
	pipeGrace   time.Duration // how long a leftover grandchild may hold the output pipes
	outputBytes int           // kept from each of stdout and stderr (ports/SPEC.md)
}

var defaultAgentLimits = agentLimits{pipeGrace: 2 * time.Second, outputBytes: 1 << 20}

// Why an attempt failed (ports/SPEC.md); a failed attempt keeps none of its output.
var (
	errAgentTimeout     = errors.New("timed out")
	errAgentOutputLimit = errors.New("output over 1 MiB")
)

type Agent struct {
	Spec          AgentSpec
	Path          string // "" when not installed
	Ready, Active bool
}

func (a Agent) State() string {
	switch {
	case a.Ready:
		return "ready"
	case a.Path != "":
		return "installed"
	}
	return "missing"
}

// DetectAgents never runs a model: it checks PATH, auth markers and the "inside" env var.
func DetectAgents() []Agent {
	return detectAgents(os.Getenv, homeDir(os.Getenv))
}

// homeDir is HOME, else USERPROFILE (ports/SPEC.md). os.UserHomeDir reads only USERPROFILE on Windows and only
// HOME elsewhere, so the same machine would be signed in for this port and not for the others.
func homeDir(getenv func(string) string) string {
	if home := getenv("HOME"); home != "" {
		return home
	}
	return getenv("USERPROFILE")
}

// detectAgents lists every agent, the ones this program runs inside first. A home that is not absolute skips
// the path markers: joined to "" or a relative path they would be looked for in the working directory, where a
// project's own .claude/ folder would pass for a sign-in.
func detectAgents(getenv func(string) string, home string) []Agent {
	var active, rest []Agent
	for _, s := range Agents {
		a := Agent{Spec: s, Path: lookBin(s.Bin, getenv("PATH"))}
		a.Ready = a.Path != "" && signedIn(s, getenv, home)
		a.Active = s.InsideEnv != "" && getenv(s.InsideEnv) != ""
		if a.Active {
			active = append(active, a)
		} else {
			rest = append(rest, a)
		}
	}
	return append(active, rest...)
}

func signedIn(s AgentSpec, getenv func(string) string, home string) bool {
	for _, e := range s.AuthEnv {
		if getenv(e) != "" {
			return true
		}
	}
	if !filepath.IsAbs(home) {
		return false
	}
	for _, p := range s.AuthPaths {
		if _, err := os.Stat(filepath.Join(home, p)); err == nil {
			return true
		}
	}
	return false
}

func (a Agent) Line() string {
	s := a.Spec.ID + " " + a.State()
	if a.Active {
		s += " active"
	}
	p := a.Path
	if p == "" {
		p = "-"
	}
	return s + " " + p
}

func sideName(side byte) string {
	if side == 'w' {
		return "White"
	}
	return "Black"
}

func AgentPrompt(c *Chess, sanHistory []string) string {
	var legal []string
	for _, m := range c.Moves() {
		legal = append(legal, c.SAN(m))
	}
	history := "(none)"
	if len(sanHistory) > 0 {
		history = strings.Join(sanHistory, " ")
	}
	return fmt.Sprintf("You are playing chess as %s in a game against a human. Do not use any tools.\n"+
		"Position (FEN): %s\nMoves so far: %s\nLegal moves: %s\n"+
		"Reply with exactly one line: MOVE: <one move copied from the legal moves list>",
		sideName(c.Turn), c.FEN(), history, strings.Join(legal, ", "))
}

var (
	// escapeSequence matches CSI sequences (private and intermediate bytes included) and OSC strings (ports/SPEC.md).
	escapeSequence = regexp.MustCompile(`\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?`)
	// After cleaning, U+0020 is the only space; RE2's \s would mean ASCII whitespace alone.
	moveClaim = regexp.MustCompile(`(?i)MOVE: *([^ ]+)`)
	spaceRun  = regexp.MustCompile(` +`)
)

// cleanOutput makes agent output, which is untrusted and may reach the user's terminal, safe to parse and
// show: invalid UTF-8 is replaced, escape sequences are removed, and every other control character and every
// Unicode space becomes U+0020.
func cleanOutput(out string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.White_Space, r) {
			return ' '
		}
		return r
	}, escapeSequence.ReplaceAllString(toValidUTF8(out), ""))
}

// toValidUTF8 replaces each maximal invalid subsequence with one U+FFFD, the Unicode Standard's recommended
// practice and what every other port does; Go's own conversions replace each invalid byte.
func toValidUTF8(s string) string {
	var b strings.Builder
	for len(s) > 0 {
		if r, size := utf8.DecodeRuneInString(s); r != utf8.RuneError || size > 1 {
			b.WriteString(s[:size])
			s = s[size:]
			continue
		}
		b.WriteRune(utf8.RuneError)
		s = s[maximalSubpart(s):]
	}
	return b.String()
}

// maximalSubpart is the length of the longest start of s, which holds no valid character, that could still begin
// one: the lead byte and the continuation bytes that fit it (Unicode Table 3-7, Well-Formed UTF-8 Byte Sequences).
func maximalSubpart(s string) int {
	const continuationLow, continuationHigh = 0x80, 0xBF
	low, high, continuations := byte(continuationLow), byte(continuationHigh), 0
	switch lead := s[0]; {
	case lead >= 0xC2 && lead <= 0xDF:
		continuations = 1
	case lead == 0xE0:
		low, continuations = 0xA0, 2
	case lead == 0xED:
		high, continuations = 0x9F, 2
	case lead >= 0xE1 && lead <= 0xEF:
		continuations = 2
	case lead == 0xF0:
		low, continuations = 0x90, 3
	case lead >= 0xF1 && lead <= 0xF3:
		continuations = 3
	case lead == 0xF4:
		high, continuations = 0x8F, 3
	}
	n := 1
	for n <= continuations && n < len(s) && s[n] >= low && s[n] <= high {
		n++
		low, high = continuationLow, continuationHigh
	}
	return n
}

// ParseAgentMove finds the first "MOVE: x" in the reply and matches it against the legal moves.
func ParseAgentMove(c *Chess, reply string) (Move, bool) {
	claim := moveClaim.FindStringSubmatch(cleanOutput(reply))
	if claim == nil {
		return Move{}, false
	}
	return c.ParseMove(claim[1])
}

var shimTarget = regexp.MustCompile(`(?i)"%~?dp0%\\([^"]+\.[cm]?js)"`)

func readFile(path string) (string, error) {
	b, err := os.ReadFile(path)
	return string(b), err
}

// commandFor runs npm .cmd/.bat shims (Windows) as `node <target>`: cmd.exe would break the
// multi-line prompt and treat < > as redirection. Any other batch file is refused. node comes
// from the absolute entries of searchPath, like the agent binaries.
func commandFor(path string, args []string, read func(string) (string, error),
	searchPath string) (string, []string, error) {
	if ext := strings.ToLower(filepath.Ext(path)); ext != ".cmd" && ext != ".bat" {
		return path, args, nil
	}
	text, err := read(path)
	hit := shimTarget.FindStringSubmatch(text)
	if err != nil || hit == nil {
		return "", nil, fmt.Errorf("%s is a batch file gnomus chess cannot run safely; install the CLI's native binary",
			filepath.Base(path))
	}
	node := findOnPath(searchPath, nodeExecutable)
	if node == "" {
		return "", nil, errors.New("node is not on PATH, so the npm shim cannot run")
	}
	return node, append([]string{filepath.Join(filepath.Dir(path), hit[1])}, args...), nil
}

// lookBin finds an agent CLI in searchPath; see agentBinaryNames for the names tried per directory.
func lookBin(bin, searchPath string) string {
	return findOnPath(searchPath, agentBinaryNames(bin)...)
}

// findOnPath returns the first executable file named one of names in an absolute searchPath entry.
// Relative entries are skipped, so the current directory is never searched.
func findOnPath(searchPath string, names ...string) string {
	for _, dir := range filepath.SplitList(searchPath) {
		if !filepath.IsAbs(dir) {
			continue
		}
		for _, name := range names {
			p := filepath.Join(dir, name)
			if st, err := os.Stat(p); err == nil && st.Mode().IsRegular() && isExecutable(st) {
				return p
			}
		}
	}
	return ""
}

// agentEnv is the user's environment minus the "running inside an agent" markers, so a nested run starts clean.
func agentEnv(env []string) []string {
	var out []string
	for _, kv := range env {
		if !isInsideMarker(kv) {
			out = append(out, kv)
		}
	}
	return out
}

func isInsideMarker(kv string) bool {
	for _, s := range Agents {
		if s.InsideEnv != "" && strings.HasPrefix(kv, s.InsideEnv+"=") {
			return true
		}
	}
	return false
}

// AskAgent runs the agent headlessly (no shell, stdin closed) in a fresh empty folder (not the user's
// project; it still runs with the user's permissions) until it exits or ctx ends, and returns stdout
// followed by stderr: a CLI that echoes the prompt on stderr must not have the prompt's own "MOVE:"
// line read as its answer. Each stream is decoded on its own, so a character cannot begin on stdout and end on
// stderr. An agent that exits, whatever its status, gives its output and no error; an error
// is a failed attempt (ports/SPEC.md), and the output is then "".
func AskAgent(ctx context.Context, a Agent, prompt string) (string, error) {
	return askAgent(ctx, a, prompt, defaultAgentLimits)
}

func askAgent(ctx context.Context, a Agent, prompt string, limits agentLimits) (string, error) {
	name, args, err := commandFor(a.Path, a.Spec.Args(prompt), readFile, os.Getenv("PATH"))
	if err != nil {
		return "", err
	}
	dir, err := os.MkdirTemp("", "gnomus-agent-")
	if err != nil {
		return "", fmt.Errorf("agent folder: %w", err)
	}
	// A leftover empty temp folder costs nothing, and a cleanup error must not cost the move.
	defer func() { _ = os.RemoveAll(dir) }()

	runCtx, stop := context.WithCancel(ctx)
	defer stop()
	cmd := exec.CommandContext(runCtx, name, args...)
	cmd.Dir = dir
	cmd.Env = agentEnv(os.Environ())
	cmd.WaitDelay = limits.pipeGrace
	killTreeOnCancel(cmd)
	// exec cancels only an agent it has not yet seen exit, so a deadline that passes during the pipe grace of an
	// agent that has already exited is no timeout (ports/SPEC.md). Wait returns after Cancel, so no race on the flag.
	killTree, killedRunning := cmd.Cancel, false
	cmd.Cancel = func() error {
		killedRunning = true
		return killTree()
	}
	stdout := &cappedBuffer{limit: limits.outputBytes, overflow: stop}
	stderr := &cappedBuffer{limit: limits.outputBytes, overflow: stop}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	if err := cmd.Start(); err != nil {
		return "", startFailure(a.Path, err)
	}
	err = cmd.Wait()
	switch {
	case stdout.overflowed || stderr.overflowed:
		return "", errAgentOutputLimit
	case killedRunning && errors.Is(ctx.Err(), context.DeadlineExceeded):
		return "", errAgentTimeout
	case errors.Is(err, exec.ErrWaitDelay):
		// The agent exited, but children it left behind held the pipes past the grace: keep what arrived.
		killLeftovers(cmd)
	}
	return toValidUTF8(stdout.String()) + toValidUTF8(stderr.String()), nil
}

// startFailure names the agent by its file name and keeps only the system's reason, which the fallback note
// quotes: exec's own message leads with the full path and would push the reason out of the snippet.
func startFailure(path string, err error) error {
	var pathErr *fs.PathError
	if errors.As(err, &pathErr) {
		err = pathErr.Err
	}
	return fmt.Errorf("could not start %s: %w", filepath.Base(path), err)
}

// cappedBuffer keeps the first limit bytes written to it. Past that it calls overflow once, to stop
// the agent, and discards the rest instead of growing without bound.
type cappedBuffer struct {
	buf        bytes.Buffer
	limit      int
	overflow   func()
	overflowed bool
}

func (b *cappedBuffer) Write(p []byte) (int, error) {
	room := b.limit - b.buf.Len()
	if len(p) <= room {
		return b.buf.Write(p)
	}
	b.buf.Write(p[:room])
	if !b.overflowed {
		b.overflowed = true
		b.overflow()
	}
	return len(p), nil
}

func (b *cappedBuffer) String() string { return b.buf.String() }

// AgentMove asks up to agentAttempts times. On failure it returns ok=false and, for the fallback note, the
// last attempt's output or, when that attempt failed, its reason.
func AgentMove(a Agent, c *Chess, sanHistory []string) (m Move, ok bool, out string) {
	return agentMove(a, c, sanHistory, AskAgent)
}

// agentMove is AgentMove with the run injected. A failed attempt counts, and its reason is never read for a move.
func agentMove(a Agent, c *Chess, sanHistory []string,
	ask func(context.Context, Agent, string) (string, error)) (m Move, ok bool, out string) {
	prompt := AgentPrompt(c, sanHistory)
	for range agentAttempts {
		ctx, cancel := context.WithTimeout(context.Background(), agentTimeout)
		reply, err := ask(ctx, a, prompt)
		cancel()
		if err != nil {
			out = err.Error()
			continue
		}
		if m, ok = ParseAgentMove(c, reply); ok {
			return m, true, reply
		}
		out = reply
	}
	return Move{}, false, out
}

// fallbackNote quotes the start of a failed reply.
func fallbackNote(id, out string) string {
	return fmt.Sprintf("%s did not answer with a legal move (%s); the engine plays instead.", id, snippet(out))
}

// snippet is agent output for the fallback note: cleaned, runs of spaces collapsed, trimmed, capped.
func snippet(out string) string {
	words := strings.Trim(spaceRun.ReplaceAllString(cleanOutput(out), " "), " ")
	if r := []rune(words); len(r) > snippetChars {
		return string(r[:snippetChars])
	}
	return words
}
