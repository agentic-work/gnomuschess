// Gnomus Chess, Go terminal port: command line and the interactive game loop.
// Must not break the CLI flags and the exact user-facing lines in ports/SPEC.md
// ("<who> plays <SAN>", the fallback note, the About and no-agent text).
package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
)

const (
	engineID   = "engine"
	engineName = "Gnomus engine"
	noAgentMsg = "No AI coding agent CLI found (Claude Code, Codex CLI or Gemini CLI)"
	aboutText  = "gnomus chess - https://github.com/agentic-work/gnomuschess\n" +
		"  https://gnomus.ai - What do you want to make?"
	helpText = "Moves: SAN (e4, Nf3, O-O, e8=Q) or UCI (e2e4, e7e8q). Commands: moves, undo, about, help, quit."
	// usageText goes to stdout for -h and --help, and to stderr after every usage error.
	usageText = "usage: gnomuschess [--opponent engine|auto|claude|codex|gemini] [--color w|b] [--depth 1-5]\n" +
		"       gnomuschess --agents | --about\n" +
		"       gnomuschess --perft DEPTH [FEN]\n" +
		"       gnomuschess --bestmove DEPTH FEN"
)

const (
	exitOK      = 0
	exitFailure = 1
	exitUsage   = 2 // ports/SPEC.md: a usage error or refused input (bad DEPTH, FEN, option or opponent)
)

const (
	defaultDepth = 3
	maxPlayDepth = 5
	// maxSearchDepth caps the DEPTH of --perft and --bestmove (ports/SPEC.md): no search that deep can finish,
	// and the cap keeps the recursion far inside the stack.
	maxSearchDepth = 99
)

type command int

const (
	playGame command = iota
	printUsage
	printAbout
	printAgents
	printPerft
	printBestMove
)

type options struct {
	command       command
	depth         int    // engine depth in a game, or the DEPTH of --perft and --bestmove
	fen           string // --perft and --bestmove only; "" is the start position for --perft and missing for --bestmove
	opponent      string
	opponentGiven bool   // --opponent was given, even as "", which is refused rather than asked about
	color         string // "" asks
}

// usageError is a mistake in the command line, its FEN or the chosen opponent: exit status 2.
type usageError string

func (e usageError) Error() string { return string(e) }

func main() {
	// A closed stdout must surface as a write error, which run reports with exit status 1 (ports/SPEC.md); by
	// default the Go runtime ends the program with SIGPIPE instead.
	signal.Ignore(syscall.SIGPIPE)
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	opts, err := parseArgs(args)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "gnomuschess: %v\n%s\n", err, usageText) // the exit status says it all if this fails
		return exitUsage
	}
	err = execute(opts, stdin, stdout, rand.IntN)
	if err == nil {
		return exitOK
	}
	_, _ = fmt.Fprintln(stderr, "gnomuschess:", err) // with stderr failing too, the exit status is all that is left
	var usage usageError
	if errors.As(err, &usage) {
		return exitUsage
	}
	return exitFailure
}

// parseArgs reads the arguments left to right, checks each option's value as it is read, and stops at the first
// command (ports/SPEC.md). Without --color or --opponent the game asks for both.
func parseArgs(args []string) (options, error) {
	opts := options{command: playGame, depth: defaultDepth}
	chosen := false
	for i := 0; i < len(args); i++ {
		switch arg := args[i]; arg {
		case "-h", "--help":
			return options{command: printUsage}, nil
		case "--about":
			return options{command: printAbout}, nil
		case "--agents":
			return options{command: printAgents}, nil
		case "--perft", "--bestmove":
			return searchCommand(arg, args[i+1:])
		case "--opponent", "--color", "--depth":
			if i+1 == len(args) {
				return options{}, usageError(arg + " needs a value")
			}
			i++
			if err := opts.set(arg, args[i]); err != nil {
				return options{}, err
			}
			chosen = chosen || arg != "--depth"
		default:
			return options{}, usageError("unknown option " + arg)
		}
	}
	if chosen && opts.color == "" {
		opts.color = "w"
	}
	return opts, nil
}

// set applies one game option, refusing a value ports/SPEC.md does not allow.
func (o *options) set(option, value string) error {
	switch option {
	case "--opponent":
		o.opponent, o.opponentGiven = value, true
	case "--color":
		if value != "w" && value != "b" {
			return usageError("--color must be w or b")
		}
		o.color = value
	default:
		depth, ok := wholeNumber(value, maxPlayDepth)
		if !ok {
			return usageError(fmt.Sprintf("--depth must be a whole number from 1 to %d", maxPlayDepth))
		}
		o.depth = depth
	}
	return nil
}

// searchCommand reads --perft DEPTH [FEN] or --bestmove DEPTH FEN; the FEN is every argument after DEPTH, and
// one of nothing but spaces is no FEN.
func searchCommand(name string, rest []string) (options, error) {
	if len(rest) == 0 {
		return options{}, usageError(name + " needs a DEPTH")
	}
	depth, ok := wholeNumber(rest[0], maxSearchDepth)
	if !ok {
		return options{}, usageError(fmt.Sprintf("%s DEPTH must be a whole number from 1 to %d", name, maxSearchDepth))
	}
	fen := strings.Join(rest[1:], " ")
	if strings.Trim(fen, " ") == "" {
		fen = ""
	}
	if name == "--perft" {
		return options{command: printPerft, depth: depth, fen: fen}, nil
	}
	if fen == "" {
		return options{}, usageError("--bestmove needs a FEN")
	}
	return options{command: printBestMove, depth: depth, fen: fen}, nil
}

// wholeNumber reads ASCII digits only (strconv.Atoi would also take a sign) with a value from 1 to limit.
func wholeNumber(text string, limit int) (int, bool) {
	if text == "" || strings.Trim(text, "0123456789") != "" {
		return 0, false
	}
	n, err := strconv.Atoi(text)
	return n, err == nil && n >= 1 && n <= limit
}

// execute runs one command; pick chooses among equally good engine moves.
func execute(opts options, stdin io.Reader, stdout io.Writer, pick func(int) int) error {
	out := &printer{w: stdout}
	switch opts.command {
	case printUsage:
		out.println(usageText)
		return out.err
	case printAbout:
		out.println(aboutText)
		return out.err
	case printAgents:
		printAgentList(out, DetectAgents())
		return out.err
	}
	pos, err := loadPosition(opts.fen)
	if err != nil {
		return err
	}
	switch opts.command {
	case printPerft:
		out.println(Perft(pos, opts.depth))
	case printBestMove:
		printBest(out, pos, opts.depth, pick)
	default:
		return play(stdin, out, pos, opts, pick)
	}
	return out.err
}

func loadPosition(fen string) (*Chess, error) {
	if fen == "" {
		fen = StartFEN
	}
	c, err := NewChess(fen)
	if err != nil {
		// ports/SPEC.md pins the whole line, so the FEN that Load's error quotes is not repeated.
		return nil, usageError("bad FEN")
	}
	return c, nil
}

func printAgentList(out *printer, agents []Agent) {
	for _, a := range agents {
		out.println(a.Line())
	}
	if allMissing(agents) {
		out.println(noAgentMsg)
	}
}

func printBest(out *printer, pos *Chess, depth int, pick func(int) int) {
	m, ok := BestMove(pos, depth, pick)
	if !ok {
		out.println("(none)")
		return
	}
	out.println(UCI(m))
}

func allMissing(agents []Agent) bool {
	for _, a := range agents {
		if a.Path != "" {
			return false
		}
	}
	return true
}

// printer writes the program's output and keeps the first write error, so a closed stdout ends the
// game instead of being ignored line by line.
type printer struct {
	w   io.Writer
	err error
}

func (p *printer) printf(format string, args ...any) {
	if p.err != nil {
		return
	}
	if _, err := fmt.Fprintf(p.w, format, args...); err != nil {
		p.err = fmt.Errorf("writing output: %w", err)
	}
}

func (p *printer) println(args ...any) { p.printf("%s", fmt.Sprintln(args...)) }

// game is one interactive game between the human and the engine or an agent.
type game struct {
	in       *bufio.Reader
	inErr    error // why reading input failed, other than its end
	out      *printer
	pos      *Chess
	sans     []string
	human    byte
	agent    *Agent // nil when the engine plays
	opponent string // what the banner and the move announcements call the opponent
	depth    int
	pick     func(int) int
}

func play(stdin io.Reader, out *printer, pos *Chess, opts options, pick func(int) int) error {
	g := &game{in: bufio.NewReader(stdin), out: out, pos: pos, depth: opts.depth, pick: pick}
	if err := g.setUp(opts); err != nil {
		return err
	}
	for out.err == nil {
		if !g.step() {
			break
		}
	}
	if g.inErr != nil {
		return fmt.Errorf("reading moves: %w", g.inErr)
	}
	return out.err
}

func (g *game) setUp(opts options) error {
	g.human = g.askColor(opts.color)
	agents := DetectAgents()
	if allMissing(agents) {
		g.out.println(noAgentMsg)
	}
	agent, err := g.pickOpponent(opts, agents)
	if err != nil {
		return err
	}
	g.agent, g.opponent = agent, engineName
	if agent != nil {
		g.opponent = agent.Spec.Name
	}
	g.out.printf("You are %s against %s. Type a move (e4, Nf3, e7e8q), 'moves', 'undo', 'help' or 'quit'. "+
		"Type 'about' for more.\n", sideName(g.human), g.opponent)
	return nil
}

// askColor returns the --color side, or asks when it was not given; anything but b means white.
func (g *game) askColor(color string) byte {
	if color == "" {
		g.out.printf("Play White or Black? [w/b] ")
		color, _ = g.readLine()
		color = strings.ToLower(color)
	}
	if strings.HasPrefix(color, "b") {
		return 'b'
	}
	return 'w'
}

// pickOpponent resolves the --opponent flag, or asks when it was not given, to nil for the engine or an
// installed agent.
func (g *game) pickOpponent(opts options, agents []Agent) (*Agent, error) {
	if !opts.opponentGiven {
		return g.askOpponent(agents), nil
	}
	id := opts.opponent
	if id == engineID {
		return nil, nil
	}
	for i, a := range agents {
		if (id == "auto" && a.Ready) || a.Spec.ID == id {
			if a.Path == "" {
				return nil, usageError(id + " is not installed")
			}
			return &agents[i], nil
		}
	}
	if id != "auto" {
		return nil, usageError(fmt.Sprintf("unknown opponent %q", id))
	}
	return nil, nil
}

// askOpponent lists the engine and every installed agent by id. An agent run can cost money, so an answer that
// names none of them, the empty one and the end of input included, is the engine (ports/SPEC.md).
func (g *game) askOpponent(agents []Agent) *Agent {
	g.out.println("Opponents:")
	g.out.println("  " + engineID)
	for _, a := range agents {
		if a.Path != "" {
			g.out.printf("  %s (%s)\n", a.Spec.ID, a.State())
		}
	}
	g.out.printf("Choose opponent [%s]: ", engineID)
	answer, _ := g.readLine()
	for i, a := range agents {
		if a.Path != "" && a.Spec.ID == answer {
			return &agents[i]
		}
	}
	return nil
}

// readLine returns the next line of human input (ports/SPEC.md): up to a line feed, without a carriage return
// before it, as UTF-8, trimmed of spaces and tabs. ok is false at the end of input or when reading fails.
func (g *game) readLine() (line string, ok bool) {
	line, err := g.in.ReadString('\n')
	if err != nil && (!errors.Is(err, io.EOF) || line == "") {
		if !errors.Is(err, io.EOF) {
			g.inErr = err
		}
		return "", false
	}
	line = strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
	return strings.Trim(toValidUTF8(line), " \t"), true
}

// step shows the board and plays one turn; it returns false once the game is over or the human leaves.
func (g *game) step() bool {
	printBoard(g.out, g.pos)
	if status := g.pos.Status(); status != "playing" {
		g.out.println(gameOverText(status, g.pos.Turn))
		return false
	}
	if g.pos.Turn != g.human {
		g.computerTurn()
		return true
	}
	return g.humanTurn()
}

// gameOverText is the line ports/SPEC.md pins for a finished game; turn is the side left without a move.
func gameOverText(status string, turn byte) string {
	switch status {
	case "checkmate":
		return "Checkmate. " + sideName(other(turn)) + " wins."
	case "stalemate":
		return "Stalemate. Draw."
	default:
		return "Draw."
	}
}

func (g *game) computerTurn() {
	m, who := g.computerMove()
	san := g.pos.SAN(m)
	g.pos.Move(m)
	g.sans = append(g.sans, san)
	g.out.printf("%s plays %s\n", who, san)
}

// computerMove asks the agent (if any) and falls back to the engine, returning who actually moved.
func (g *game) computerMove() (Move, string) {
	if g.agent != nil {
		g.out.printf("%s is thinking...\n", g.agent.Spec.Name)
		m, ok, reply := AgentMove(*g.agent, g.pos, g.sans)
		if ok {
			return m, g.agent.Spec.Name
		}
		g.out.println(fallbackNote(g.agent.Spec.ID, reply))
	}
	m, _ := BestMove(g.pos, g.depth, g.pick) // step only asks for a move while the game is still playing
	return m, engineName
}

func (g *game) humanTurn() bool {
	if g.pos.InCheck() {
		g.out.println("Check!")
	}
	g.out.printf("%s> ", sideName(g.human))
	text, ok := g.readLine()
	if !ok {
		g.out.println()
		return false
	}
	switch text {
	case "":
	case "quit", "exit":
		return false
	case "about":
		g.out.println(aboutText)
	case "help":
		g.out.println(helpText)
	case "moves":
		g.listMoves()
	case "undo":
		g.undo()
	default:
		g.humanMove(text)
	}
	return true
}

func (g *game) listMoves() {
	var sans []string
	for _, m := range g.pos.Moves() {
		sans = append(sans, g.pos.SAN(m))
	}
	g.out.println(strings.Join(sans, " "))
}

// undo takes back the opponent's reply and the human's move before it. The human only types on their
// own turn, so the last move is always the opponent's; after an engine opening that is the only move,
// and taking it back lets the engine move again.
func (g *game) undo() {
	for range 2 {
		if !g.pos.Undo() {
			return
		}
		g.sans = g.sans[:len(g.sans)-1]
	}
}

func (g *game) humanMove(text string) {
	m, ok := g.pos.ParseMove(text)
	if !ok {
		g.out.printf("Not a legal move: %s. Type 'moves' to list them.\n", text)
		return
	}
	g.sans = append(g.sans, g.pos.SAN(m))
	g.pos.Move(m)
}

func printBoard(out *printer, c *Chess) {
	for r := 7; r >= 0; r-- {
		out.printf("%d ", r+1)
		for f := range 8 {
			p := c.Board[at(f, r)]
			if p == 0 {
				p = '.'
			}
			out.printf(" %c", p)
		}
		out.println()
	}
	out.println("   a b c d e f g h")
}
