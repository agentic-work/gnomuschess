// Command-line and game tests: the exact user-facing text from ports/SPEC.md and the exit statuses.
package main

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"testing"
)

func TestCommands(t *testing.T) {
	const kiwipete = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"
	cases := []struct {
		name   string
		args   []string
		stdout string
	}{
		{"about", []string{"--about"}, aboutWant},
		{"perft from the start", []string{"--perft", "2"}, "400\n"},
		{"perft of a quoted FEN", []string{"--perft", "2", kiwipete}, "2039\n"},
		{"perft of an unquoted FEN", append([]string{"--perft", "2"}, strings.Fields(kiwipete)...), "2039\n"},
		{"bestmove", []string{"--bestmove", "3", backRankMate}, "a1a8\n"},
		{"bestmove of an unquoted FEN", append([]string{"--bestmove", "3"}, strings.Fields(backRankMate)...), "a1a8\n"},
		{"bestmove without a legal move", []string{"--bestmove", "1", "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"}, "(none)\n"},
		{"perft of an empty FEN counts the start", []string{"--perft", "1", ""}, "20\n"},
		{"perft of a FEN of spaces counts the start", []string{"--perft", "1", "  "}, "20\n"},
		{"perft at the largest depth", []string{"--perft", "99", "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"}, "0\n"},
		{"perft with leading zeros", []string{"--perft", "02"}, "400\n"},
		{"reading stops at the first command", []string{"--about", "--color", "x"}, aboutWant},
		{"help", []string{"-h"}, usageText + "\n"},
		{"long help", []string{"--help"}, usageText + "\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := runCLI("", tc.args...); got != (runResult{exitOK, tc.stdout, ""}) {
				t.Fatalf("got %+v", got)
			}
		})
	}
}

func TestAgentsCommandWithNoAgents(t *testing.T) {
	noAgents(t)
	want := "claude missing -\ncodex missing -\ngemini missing -\n" + noAgentMsg + "\n"
	if got := runCLI("", "--agents"); got != (runResult{exitOK, want, ""}) {
		t.Fatalf("got %+v", got)
	}
}

func TestAgentsCommandWithAnInstalledAgent(t *testing.T) {
	installAgent(t, "reply", "")
	got := runCLI("", "--agents")
	if got.code != exitOK || !strings.HasPrefix(got.stdout, "claude ready ") ||
		strings.Contains(got.stdout, noAgentMsg) {
		t.Fatalf("got %+v", got)
	}
}

func TestUsageErrorsExitWithStatus2(t *testing.T) {
	const (
		perftDepth    = "gnomuschess: --perft DEPTH must be a whole number from 1 to 99\n"
		bestmoveDepth = "gnomuschess: --bestmove DEPTH must be a whole number from 1 to 99\n"
		gameDepth     = "gnomuschess: --depth must be a whole number from 1 to 5\n"
	)
	cases := []struct {
		name   string
		args   []string
		stderr string
	}{
		{"perft depth 0", []string{"--perft", "0"}, perftDepth},
		{"perft depth 100", []string{"--perft", "100"}, perftDepth},
		{"perft depth with a sign", []string{"--perft", "+2"}, perftDepth},
		{"perft depth past int64", []string{"--perft", "99999999999999999999"}, "gnomuschess: --perft DEPTH must be"},
		{"perft without a depth", []string{"--perft"}, "gnomuschess: --perft needs a DEPTH\n"},
		{"bestmove depth 0", []string{"--bestmove", "0", backRankMate}, bestmoveDepth},
		{"bestmove without a FEN", []string{"--bestmove", "2"}, "gnomuschess: --bestmove needs a FEN\n"},
		{"bestmove with a FEN of spaces", []string{"--bestmove", "2", "  "}, "gnomuschess: --bestmove needs a FEN\n"},
		{"a word after the FEN", []string{"--bestmove", "1", backRankMate, "extra"}, "gnomuschess: bad FEN"},
		{"an option after DEPTH is part of the FEN", []string{"--perft", "1", "--about"}, "gnomuschess: bad FEN"},
		{"perft depth not a number", []string{"--perft", "2x"}, perftDepth},
		{"perft with an equals sign", []string{"--perft=2"}, "gnomuschess: unknown option --perft=2\n"},
		{"game depth 0", []string{"--depth", "0"}, gameDepth},
		{"game depth 6", []string{"--depth", "6"}, gameDepth},
		{"game depth before a command", []string{"--depth", "9", "--about"}, gameDepth},
		{"colour", []string{"--color", "x"}, "gnomuschess: --color must be w or b\n"},
		{"colour before a command", []string{"--color", "W", "--perft", "1"}, "gnomuschess: --color must be w or b\n"},
		{"option without its value", []string{"--color"}, "gnomuschess: --color needs a value\n"},
		{"unknown flag", []string{"--nope"}, "gnomuschess: unknown option --nope\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := runCLI("", tc.args...)
			if got.code != exitUsage || got.stdout != "" || !strings.Contains(got.stderr, tc.stderr) {
				t.Fatalf("got %+v", got)
			}
		})
	}
}

func TestOpponentErrorsExitWithStatus2(t *testing.T) {
	cases := []struct{ opponent, stderr string }{
		{"claude", "gnomuschess: claude is not installed\n"},
		{"nobody", "gnomuschess: unknown opponent \"nobody\"\n"},
		{"", "gnomuschess: unknown opponent \"\"\n"},
	}
	for _, tc := range cases {
		t.Run(tc.opponent, func(t *testing.T) {
			noAgents(t)
			got := runCLI("", "--opponent", tc.opponent)
			if got.code != exitUsage || got.stderr != tc.stderr {
				t.Fatalf("got %+v", got)
			}
		})
	}
}

func TestAutoWithoutAReadyAgentIsTheEngine(t *testing.T) {
	noAgents(t)
	if got := runCLI("quit\n", "--opponent", "auto"); got.code != exitOK || !strings.Contains(got.stdout, bannerWhite) {
		t.Fatalf("got %+v", got)
	}
}

// ports/SPEC.md pins the whole of stderr for a refused FEN: no FEN echoed back, no usage text.
func TestBadFENPrintsOnlyThePinnedLine(t *testing.T) {
	for _, command := range []string{"--perft", "--bestmove"} {
		t.Run(command, func(t *testing.T) {
			got := runCLI("", command, "1", "not a fen")
			if got.code != exitUsage || got.stdout != "" || got.stderr != "gnomuschess: bad FEN\n" {
				t.Fatalf("got %+v", got)
			}
		})
	}
}

func TestUsageErrorsEndWithTheUsage(t *testing.T) {
	if got := runCLI("", "--nope"); !strings.HasSuffix(got.stderr, "\n"+usageText+"\n") {
		t.Fatalf("got %+v", got)
	}
}

func TestWriteErrorsExitWithStatus1(t *testing.T) {
	cases := []struct {
		name  string
		args  []string
		stdin string
		limit int
	}{
		{"about", []string{"--about"}, "", 0},
		{"perft", []string{"--perft", "1"}, "", 0},
		{"agents", []string{"--agents"}, "", 0},
		{"game", []string{"--opponent", "engine"}, strings.Repeat("moves\n", 100), 1000},
		{"setup", []string{"--opponent", "engine"}, "", 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			noAgents(t)
			var stderr bytes.Buffer
			code := run(tc.args, strings.NewReader(tc.stdin), &failingWriter{limit: tc.limit}, &stderr)
			if code != exitFailure || stderr.String() != "gnomuschess: writing output: stdout closed\n" {
				t.Fatalf("got %d %q", code, stderr.String())
			}
		})
	}
}

// writeLog fails every write with an error naming the write's number, and counts the writes.
type writeLog struct{ writes int }

func (w *writeLog) Write([]byte) (int, error) {
	w.writes++
	return 0, fmt.Errorf("write %d failed", w.writes)
}

func TestPrinterStopsAtTheFirstError(t *testing.T) {
	w := &writeLog{}
	p := &printer{w: w}
	p.printf("a")
	p.println("b")
	if w.writes != 1 || p.err == nil || p.err.Error() != "writing output: write 1 failed" {
		t.Fatalf("%d writes, error %v", w.writes, p.err)
	}
}

func TestReadErrorsExitWithStatus1(t *testing.T) {
	noAgents(t)
	var stdout, stderr bytes.Buffer
	code := run([]string{"--opponent", "engine"}, failingReader(""), &stdout, &stderr)
	if code != exitFailure || stderr.String() != "gnomuschess: reading moves: input device gone\n" {
		t.Fatalf("got %d %q", code, stderr.String())
	}
}

// A process test of main itself: the real exit status and streams.
func TestMainExitStatus(t *testing.T) {
	cases := []struct {
		args   []string
		code   int
		stdout string
	}{
		{[]string{"--about"}, exitOK, aboutWant},
		{[]string{"--perft", "1", "bad"}, exitUsage, ""},
	}
	for _, tc := range cases {
		t.Run(strings.Join(tc.args, " "), func(t *testing.T) {
			cmd := exec.Command(testBinary(t), tc.args...)
			cmd.Env = append(os.Environ(), runMainEnv+"=1")
			var stdout bytes.Buffer
			cmd.Stdout = &stdout
			err := cmd.Run()
			var exit *exec.ExitError
			code := exitOK
			if errors.As(err, &exit) {
				code = exit.ExitCode()
			} else if err != nil {
				t.Fatal(err)
			}
			if code != tc.code || strings.ReplaceAll(stdout.String(), "\r\n", "\n") != tc.stdout {
				t.Fatalf("got %d %q", code, stdout.String())
			}
		})
	}
}

func TestGameBannerAboutAndHelp(t *testing.T) {
	noAgents(t)
	got := runCLI("about\nhelp\nquit\n", "--opponent", "engine")
	for _, want := range []string{noAgentMsg + "\n", bannerWhite, aboutWant, specHelp + "\n"} {
		if !strings.Contains(got.stdout, want) {
			t.Errorf("missing %q in:\n%s", want, got.stdout)
		}
	}
}

func TestGameAsksForColourAndOpponentWhenNeitherIsGiven(t *testing.T) {
	noAgents(t)
	got := runCLI("b\nengine\nquit\n").stdout
	want := "Play White or Black? [w/b] " + noAgentMsg + "\nOpponents:\n  engine\nChoose opponent [engine]: " +
		"You are Black against Gnomus engine."
	if !strings.HasPrefix(got, want) {
		t.Fatalf("got:\n%s", got)
	}
}

func TestGameDefaultsToWhiteAndTheEngineWhenTheAnswersAreEmpty(t *testing.T) {
	installAgent(t, "reply", "MOVE: e5")
	if got := runCLI("\n\nquit\n").stdout; !strings.Contains(got, bannerWhite) {
		t.Fatalf("a ready agent became the default opponent:\n%s", got)
	}
}

func TestGameAsksForTheOpponentWhenOnlyTheColourIsGiven(t *testing.T) {
	noAgents(t)
	got := runCLI("\nquit\n", "--color", "b").stdout
	if !strings.Contains(got, "Choose opponent [engine]: You are Black against Gnomus engine.") ||
		strings.Contains(got, "Play White or Black?") {
		t.Fatalf("got:\n%s", got)
	}
}

func TestGameDefaultsAtTheEndOfInput(t *testing.T) {
	noAgents(t)
	if got := runCLI("").stdout; !strings.Contains(got, bannerWhite) || !strings.HasSuffix(got, "White> \n") {
		t.Fatalf("got:\n%s", got)
	}
}

func TestGameDoesNotAskForTheColourWhenTheOpponentIsGiven(t *testing.T) {
	noAgents(t)
	if got := runCLI("quit\n", "--opponent", "engine").stdout; strings.Contains(got, "Play White or Black?") {
		t.Fatalf("got:\n%s", got)
	}
}

func TestEngineMoveAnnouncement(t *testing.T) {
	noAgents(t)
	got := runCLI("quit\n", "--opponent", "engine", "--color", "b", "--depth", "1").stdout
	if !regexp.MustCompile(`(?m)^Gnomus engine plays [a-h1-8NBRQKO=x+#-]+$`).MatchString(got) ||
		strings.Contains(got, "is thinking") {
		t.Fatalf("want the engine's move announced, and not in advance:\n%s", got)
	}
}

const startMoves = "Nc3 Na3 Nh3 Nf3 a3 a4 b3 b4 c3 c4 d3 d4 e3 e4 f3 f4 g3 g4 h3 h4\n"

func TestGameCommands(t *testing.T) {
	cases := []struct {
		name, stdin string
		args        []string
		want        string // the output must contain it
	}{
		{"moves", "moves\nquit\n", nil, startMoves},
		{"illegal move", "e5\nquit\n", nil, "Not a legal move: e5. Type 'moves' to list them.\n"},
		{"undo takes back both moves", "e4\nundo\nmoves\nquit\n", nil, "White> " + startMoves},
		{"undo at the start does nothing", "undo\nmoves\nexit\n", nil, "White> " + startMoves},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			noAgents(t)
			args := append([]string{"--opponent", "engine", "--depth", "1"}, tc.args...)
			if got := runCLI(tc.stdin, args...).stdout; !strings.Contains(got, tc.want) {
				t.Fatalf("missing %q in:\n%s", tc.want, got)
			}
		})
	}
}

func TestGameIgnoresBlankLines(t *testing.T) {
	noAgents(t)
	got := runCLI("\n  \nquit\n", "--opponent", "engine").stdout
	if strings.Count(got, "White> ") != 3 || strings.Contains(got, "Illegal") {
		t.Fatalf("got:\n%s", got)
	}
}

// Undo after the engine opened takes back its move alone; it is the engine's turn again, so it replays.
func TestUndoAfterTheEngineOpenedLetsItMoveAgain(t *testing.T) {
	noAgents(t)
	got := runCLI("undo\nquit\n", "--opponent", "engine", "--color", "b", "--depth", "1").stdout
	if n := strings.Count(got, "Gnomus engine plays"); n != 2 {
		t.Fatalf("engine moved %d times:\n%s", n, got)
	}
}

func TestGameEnds(t *testing.T) {
	cases := []struct {
		name, fen, color, stdin, want string
	}{
		{"checkmate", backRankMate, "b", "", "Gnomus engine plays Ra8#\n"},
		{"stalemate", "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", "b", "", "Stalemate. Draw.\n"},
		{"draw", "8/8/4k3/8/8/4K3/8/8 w - - 0 1", "w", "", "\nDraw.\n"},
		{"human mates", backRankMate, "w", "Ra8\n", "Checkmate. White wins.\n"},
		{"check", "4k3/8/8/8/8/8/4r3/4K3 w - - 0 1", "w", "quit\n", "Check!\nWhite> "},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			noAgents(t)
			var stdout bytes.Buffer
			out := &printer{w: &stdout}
			opts := options{depth: 1, opponent: "engine", opponentGiven: true, color: tc.color}
			if err := play(strings.NewReader(tc.stdin), out, mustLoad(t, tc.fen), opts, firstPick); err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(stdout.String(), tc.want) {
				t.Fatalf("missing %q in:\n%s", tc.want, stdout.String())
			}
		})
	}
}

func TestBoardIsPrintedWhiteAtTheBottom(t *testing.T) {
	var stdout bytes.Buffer
	printBoard(&printer{w: &stdout}, mustLoad(t, StartFEN))
	want := "8  r n b q k b n r\n7  p p p p p p p p\n6  . . . . . . . .\n5  . . . . . . . .\n" +
		"4  . . . . . . . .\n3  . . . . . . . .\n2  P P P P P P P P\n1  R N B Q K B N R\n   a b c d e f g h\n"
	if stdout.String() != want {
		t.Fatalf("got:\n%s", stdout.String())
	}
}

func TestGameAgainstAnAgent(t *testing.T) {
	cases := []struct {
		name, opponent, reply string
		want                  []string
	}{
		{"agent answers", "claude", "MOVE: e5", []string{
			"You are White against Claude Code.", "Claude Code is thinking...\nClaude Code plays e5\n"}},
		{"auto picks the ready agent", "auto", "MOVE: e5", []string{"Claude Code plays e5\n"}},
		{"engine stands in", "claude", "I  resign", []string{
			"Claude Code is thinking...\n" +
				"claude did not answer with a legal move (I resign); the engine plays instead.\n" +
				"Gnomus engine plays "}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			installAgent(t, "reply", tc.reply)
			got := runCLI("e4\nquit\n", "--opponent", tc.opponent, "--depth", "1").stdout
			for _, want := range tc.want {
				if !strings.Contains(got, want) {
					t.Errorf("missing %q in:\n%s", want, got)
				}
			}
		})
	}
}

// ports/SPEC.md: the answer is a listed id; anything else is the engine, so a paid run is never a guess.
func TestOpponentQuestionAnswers(t *testing.T) {
	cases := []struct{ name, answer, want string }{
		{"an installed agent's id", "claude", "You are White against Claude Code."},
		{"a number", "1", bannerWhite},
		{"an unknown id", "nobody", bannerWhite},
		{"auto, which only --opponent takes", "auto", bannerWhite},
		{"an id in another case", "Claude", bannerWhite},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			installAgent(t, "reply", "MOVE: e5")
			t.Setenv("ANTHROPIC_API_KEY", "")
			got := runCLI("w\n"+tc.answer+"\nquit\n", "--depth", "1")
			if got.code != exitOK || !strings.Contains(got.stdout, tc.want) {
				t.Fatalf("got %+v", got)
			}
		})
	}
}

// ports/SPEC.md: a line is decoded as UTF-8, trimmed of spaces and tabs only, and never too long.
func TestHumanInputLines(t *testing.T) {
	cases := []struct{ name, line, want string }{
		{"a byte that is not UTF-8", "\x81", "Not a legal move: \ufffd."},
		{"a line far longer than any move", strings.Repeat("x", 100_000), "Not a legal move: xxx"},
		{"no-break spaces around a move", "\u00a0e4\u00a0", "Not a legal move: \u00a0e4\u00a0."},
		{"a word after the move", "e4 please", "Not a legal move: e4 please."},
		{"spaces and tabs around a move", " \te4\t ", "Gnomus engine plays"},
		{"a CRLF line ending", "e4\r", "Gnomus engine plays"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			noAgents(t)
			got := runCLI(tc.line+"\nquit\n", "--opponent", "engine", "--depth", "1")
			if got.code != exitOK || !strings.Contains(got.stdout, tc.want) {
				t.Fatalf("missing %q, got code %d, stderr %q, stdout:\n%.400s",
					tc.want, got.code, got.stderr, got.stdout)
			}
		})
	}
}

func TestOpponentMenuListsInstalledAgents(t *testing.T) {
	installAgent(t, "reply", "")
	got := runCLI("w\n\nquit\n").stdout
	want := "Opponents:\n  engine\n  claude (ready)\nChoose opponent [engine]: You are White against Gnomus engine."
	if !strings.Contains(got, want) {
		t.Fatalf("got:\n%s", got)
	}
}
