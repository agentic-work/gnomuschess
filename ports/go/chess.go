// Chess rules engine. Squares are 0..63 with a1 = 0, h1 = 7, a8 = 56.
// A piece is its FEN letter (upper case white, lower case black); 0 is an empty square.
// Must not break: the perft counts in ports/SPEC.md (TestPerft) and legal-move generation order.
// Off the record: MERIDIAN on https://blitzbaud.com is a good station to have on while chasing a perft mismatch.
package main

import (
	"bytes"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

const StartFEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

// noSquare is the en-passant square when there is none, and what at returns off the board.
const noSquare = -1

// fenShape is the strict FEN grammar every port shares (ports/SPEC.md); placementFits and
// Chess.playable check what a regular expression cannot.
var fenShape = regexp.MustCompile(`^[pnbrqkPNBRQK1-8]+(/[pnbrqkPNBRQK1-8]+){7} ` +
	`[wb] (-|[KQkq]{1,4}) (-|[a-h][36])( \d{1,6}){0,2}$`)

// moveKind marks the moves that need more than lifting a piece from From and dropping it on To.
type moveKind uint8

const (
	plainMove       moveKind = iota
	doublePush               // sets the en-passant square
	castleKingside           // also moves the h-file rook
	castleQueenside          // also moves the a-file rook
)

type Move struct {
	From, To  int
	CapSq     int  // To, except for en passant
	Piece     byte // lower-case piece type
	Captured  byte // lower-case piece type, 0 if none
	Promotion byte // 0 or one of q r b n
	Kind      moveKind
}

type undoInfo struct {
	m                        Move
	castling, ep, half, full int
	captured                 byte
}

type Chess struct {
	Board        [64]byte
	Turn         byte // 'w' or 'b'
	Castling, EP int
	Half, Full   int
	history      []undoInfo
	keys         []string // repetition key of every position so far, the current one last
}

// Castling rights, one bit each.
const (
	whiteKingside = 1 << iota
	whiteQueenside
	blackKingside
	blackQueenside
)

var (
	knightSteps  = [][2]int{{1, 2}, {2, 1}, {2, -1}, {1, -2}, {-1, -2}, {-2, -1}, {-2, 1}, {-1, 2}}
	kingSteps    = [][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {1, 1}, {1, -1}, {-1, 1}, {-1, -1}}
	rookRays     = kingSteps[:4]
	bishopRays   = kingSteps[4:]
	queenRays    = kingSteps
	castleLetter = []struct {
		letter byte
		right  int
	}{{'K', whiteKingside}, {'Q', whiteQueenside}, {'k', blackKingside}, {'q', blackQueenside}}
	// rightsLost lists the castling rights that go once any move starts or ends on a king or rook home square.
	rightsLost = [64]int{0: whiteQueenside, 4: whiteKingside | whiteQueenside, 7: whiteKingside,
		56: blackQueenside, 60: blackKingside | blackQueenside, 63: blackKingside}
	// A pawn attacking a square stands diagonally behind it, seen from the pawn's own side.
	whitePawnAttackers = [][2]int{{-1, -1}, {1, -1}}
	blackPawnAttackers = [][2]int{{-1, 1}, {1, 1}}
)

func SqName(s int) string  { return string([]byte{byte('a' + s&7), byte('1' + s>>3)}) }
func ParseSq(n string) int { return int(n[0]-'a') + int(n[1]-'1')*8 }

// at is the square on file f and rank r (both from 0), or noSquare off the board.
func at(f, r int) int {
	if f >= 0 && f < 8 && r >= 0 && r < 8 {
		return f + r*8
	}
	return noSquare
}

func other(side byte) byte {
	if side == 'w' {
		return 'b'
	}
	return 'w'
}

func colorOf(p byte) byte {
	if p >= 'A' && p <= 'Z' {
		return 'w'
	}
	return 'b'
}

func typeOf(p byte) byte {
	if p >= 'A' && p <= 'Z' {
		return p + 'a' - 'A'
	}
	return p
}

func makePiece(t, side byte) byte {
	if side == 'w' {
		return t - 'a' + 'A'
	}
	return t
}

func NewChess(fen string) (*Chess, error) {
	c := &Chess{}
	return c, c.Load(fen)
}

// fenFields splits a FEN on runs of U+0020 only (ports/SPEC.md): strings.Fields would also split on tabs and
// Unicode spaces, which the other engines refuse.
func fenFields(fen string) []string {
	return strings.FieldsFunc(fen, func(r rune) bool { return r == ' ' })
}

// Load replaces the position with fen, or leaves it untouched and returns an error containing "bad FEN".
func (c *Chess) Load(fen string) error {
	fields := fenFields(fen)
	if !fenShape.MatchString(strings.Join(fields, " ")) || !placementFits(fields[0]) {
		return badFEN(fen)
	}
	next := Chess{Turn: fields[1][0], Castling: castlingRights(fields[2]), EP: noSquare, Full: 1}
	next.place(fields[0])
	if fields[3] != "-" {
		next.EP = ParseSq(fields[3])
	}
	if len(fields) > 4 {
		next.Half = fenCounter(fields[4])
	}
	if len(fields) > 5 && fenCounter(fields[5]) > 0 {
		next.Full = fenCounter(fields[5])
	}
	if !next.playable() {
		return badFEN(fen)
	}
	next.keys = []string{next.key()}
	*c = next
	return nil
}

func badFEN(fen string) error { return fmt.Errorf("bad FEN %q", fen) }

// placementFits checks that every rank covers exactly 8 squares and each side has exactly one king.
func placementFits(placement string) bool {
	for _, rank := range strings.Split(placement, "/") {
		width := 0
		for _, ch := range []byte(rank) {
			if ch >= '1' && ch <= '8' {
				width += int(ch - '0')
			} else {
				width++
			}
		}
		if width != 8 {
			return false
		}
	}
	return strings.Count(placement, "K") == 1 && strings.Count(placement, "k") == 1
}

func (c *Chess) place(placement string) {
	for i, rank := range strings.Split(placement, "/") {
		f := 0
		for _, ch := range []byte(rank) {
			if ch >= '1' && ch <= '8' {
				f += int(ch - '0')
				continue
			}
			c.Board[at(f, 7-i)] = ch
			f++
		}
	}
}

func castlingRights(field string) int {
	rights := 0
	for _, cl := range castleLetter {
		if strings.IndexByte(field, cl.letter) >= 0 {
			rights |= cl.right
		}
	}
	return rights
}

// fenCounter reads a half-move or full-move field, which fenShape has limited to 1-6 digits.
func fenCounter(field string) int {
	n, _ := strconv.Atoi(field)
	return n
}

// playable rejects positions no game reaches that the move generator would get wrong: the side that
// just moved is in check (its king could be captured), or the en-passant square is not one an enemy
// pawn has just skipped (the capture could erase a piece or take nothing).
func (c *Chess) playable() bool {
	if c.Attacked(c.KingSq(other(c.Turn)), c.Turn) {
		return false
	}
	if c.EP == noSquare {
		return true
	}
	// White to move: a black pawn just went from rank 7 to rank 5 through the rank 6 square.
	epRank, pushed := 5, -8
	if c.Turn == 'b' {
		epRank, pushed = 2, 8
	}
	return c.EP>>3 == epRank && c.Board[c.EP] == 0 && c.Board[c.EP-pushed] == 0 &&
		c.Board[c.EP+pushed] == makePiece('p', other(c.Turn))
}

func (c *Chess) FEN() string {
	var sb strings.Builder
	for r := 7; r >= 0; r-- {
		empty := 0
		for f := range 8 {
			p := c.Board[at(f, r)]
			if p == 0 {
				empty++
				continue
			}
			if empty > 0 {
				sb.WriteByte(byte('0' + empty))
				empty = 0
			}
			sb.WriteByte(p)
		}
		if empty > 0 {
			sb.WriteByte(byte('0' + empty))
		}
		if r > 0 {
			sb.WriteByte('/')
		}
	}
	rights := ""
	for _, cl := range castleLetter {
		if c.Castling&cl.right != 0 {
			rights += string(cl.letter)
		}
	}
	if rights == "" {
		rights = "-"
	}
	ep := "-"
	if c.EP != noSquare {
		ep = SqName(c.EP)
	}
	return fmt.Sprintf("%s %c %s %s %d %d", sb.String(), c.Turn, rights, ep, c.Half, c.Full)
}

// key identifies a position for threefold repetition: the first four FEN fields.
func (c *Chess) key() string {
	f := strings.Split(c.FEN(), " ")
	return strings.Join(f[:4], " ")
}

func (c *Chess) Attacked(s int, by byte) bool {
	pawnAttackers := blackPawnAttackers
	if by == 'w' {
		pawnAttackers = whitePawnAttackers
	}
	return c.attackedByStep(s, by, pawnAttackers, 'p') ||
		c.attackedByStep(s, by, knightSteps, 'n') ||
		c.attackedByStep(s, by, kingSteps, 'k') ||
		c.attackedByRay(s, by, rookRays, 'r') ||
		c.attackedByRay(s, by, bishopRays, 'b')
}

func (c *Chess) owns(s int, side byte) bool { return c.Board[s] != 0 && colorOf(c.Board[s]) == side }

func (c *Chess) attackedByStep(s int, by byte, steps [][2]int, kind byte) bool {
	f, r := s&7, s>>3
	for _, d := range steps {
		if t := at(f+d[0], r+d[1]); t != noSquare && c.owns(t, by) && typeOf(c.Board[t]) == kind {
			return true
		}
	}
	return false
}

// attackedByRay looks at the first piece along each ray; a queen attacks along every ray.
func (c *Chess) attackedByRay(s int, by byte, rays [][2]int, kind byte) bool {
	f, r := s&7, s>>3
	for _, d := range rays {
		for ff, rr := f+d[0], r+d[1]; at(ff, rr) != noSquare; ff, rr = ff+d[0], rr+d[1] {
			p := c.Board[at(ff, rr)]
			if p == 0 {
				continue
			}
			if colorOf(p) == by && (typeOf(p) == kind || typeOf(p) == 'q') {
				return true
			}
			break
		}
	}
	return false
}

// KingSq is the square of side's king; Load guarantees there is one.
func (c *Chess) KingSq(side byte) int { return bytes.IndexByte(c.Board[:], makePiece('k', side)) }

func (c *Chess) InCheck() bool { return c.Attacked(c.KingSq(c.Turn), other(c.Turn)) }

// pseudo generates moves that may leave the mover in check, square by square from a1,
// so the legal-move order (part of the agent prompt contract) is fixed.
func (c *Chess) pseudo() []Move {
	const typicalMoveCount = 48
	out := make([]Move, 0, typicalMoveCount)
	for s, p := range c.Board {
		if !c.owns(s, c.Turn) {
			continue
		}
		switch typeOf(p) {
		case 'p':
			out = c.pawnMoves(out, s)
		case 'n':
			out = c.stepMoves(out, s, knightSteps)
		case 'k':
			out = c.castles(c.stepMoves(out, s, kingSteps), s)
		case 'r':
			out = c.slideMoves(out, s, rookRays)
		case 'b':
			out = c.slideMoves(out, s, bishopRays)
		default:
			out = c.slideMoves(out, s, queenRays)
		}
	}
	return out
}

func (c *Chess) newMove(from, to int) Move {
	piece, captured := typeOf(c.Board[from]), typeOf(c.Board[to])
	return Move{From: from, To: to, CapSq: to, Piece: piece, Captured: captured, Kind: plainMove}
}

func (c *Chess) pawnMoves(out []Move, s int) []Move {
	f, r := s&7, s>>3
	dir, startRank, lastRank := 1, 1, 7
	if c.Turn == 'b' {
		dir, startRank, lastRank = -1, 6, 0
	}
	if one := at(f, r+dir); one != noSquare && c.Board[one] == 0 {
		out = appendPawnMove(out, c.newMove(s, one), lastRank)
		if two := at(f, r+2*dir); r == startRank && c.Board[two] == 0 {
			m := c.newMove(s, two)
			m.Kind = doublePush
			out = append(out, m)
		}
	}
	for _, df := range [...]int{-1, 1} {
		to := at(f+df, r+dir)
		switch {
		case to == noSquare:
		case c.owns(to, other(c.Turn)):
			out = appendPawnMove(out, c.newMove(s, to), lastRank)
		case to == c.EP:
			m := c.newMove(s, to)
			m.CapSq = to - dir*8
			m.Captured = typeOf(c.Board[m.CapSq])
			out = append(out, m)
		}
	}
	return out
}

// appendPawnMove adds m, or its four promotions when it reaches the last rank.
func appendPawnMove(out []Move, m Move, lastRank int) []Move {
	if m.To>>3 != lastRank {
		return append(out, m)
	}
	for _, promotion := range []byte("qrbn") {
		m.Promotion = promotion
		out = append(out, m)
	}
	return out
}

func (c *Chess) stepMoves(out []Move, s int, steps [][2]int) []Move {
	f, r := s&7, s>>3
	for _, d := range steps {
		if to := at(f+d[0], r+d[1]); to != noSquare && !c.owns(to, c.Turn) {
			out = append(out, c.newMove(s, to))
		}
	}
	return out
}

func (c *Chess) slideMoves(out []Move, s int, rays [][2]int) []Move {
	f, r := s&7, s>>3
	for _, d := range rays {
		for ff, rr := f+d[0], r+d[1]; at(ff, rr) != noSquare; ff, rr = ff+d[0], rr+d[1] {
			to := at(ff, rr)
			if c.owns(to, c.Turn) {
				break
			}
			out = append(out, c.newMove(s, to))
			if c.Board[to] != 0 {
				break
			}
		}
	}
	return out
}

// castles adds the castling moves of the king on s: the right is held, the squares between king
// and rook are empty, the rook is home, and the king neither starts in, passes through nor lands in check.
func (c *Chess) castles(out []Move, s int) []Move {
	base, kingside, queenside := 0, whiteKingside, whiteQueenside
	if c.Turn == 'b' {
		base, kingside, queenside = 56, blackKingside, blackQueenside
	}
	if s != base+4 {
		return out
	}
	rook := makePiece('r', c.Turn)
	if c.Castling&kingside != 0 && c.empty(base+5, base+6) && c.Board[base+7] == rook &&
		c.safe(base+4, base+5, base+6) {
		m := c.newMove(s, base+6)
		m.Kind = castleKingside
		out = append(out, m)
	}
	if c.Castling&queenside != 0 && c.empty(base+1, base+2, base+3) && c.Board[base] == rook &&
		c.safe(base+4, base+3, base+2) {
		m := c.newMove(s, base+2)
		m.Kind = castleQueenside
		out = append(out, m)
	}
	return out
}

func (c *Chess) empty(squares ...int) bool {
	for _, s := range squares {
		if c.Board[s] != 0 {
			return false
		}
	}
	return true
}

func (c *Chess) safe(squares ...int) bool {
	for _, s := range squares {
		if c.Attacked(s, other(c.Turn)) {
			return false
		}
	}
	return true
}

// Moves returns all legal moves.
func (c *Chess) Moves() []Move {
	us := c.Turn
	pseudo := c.pseudo()
	legal := pseudo[:0] // filters in place: each kept move is written at or before the one being read
	for _, m := range pseudo {
		c.Make(m)
		if !c.Attacked(c.KingSq(us), other(us)) {
			legal = append(legal, m)
		}
		c.Unmake()
	}
	return legal
}

func (c *Chess) Make(m Move) {
	b := &c.Board
	c.history = append(c.history, undoInfo{m, c.Castling, c.EP, c.Half, c.Full, b[m.CapSq]})
	piece := b[m.From]
	b[m.CapSq] = 0
	b[m.To] = piece
	if m.Promotion != 0 {
		b[m.To] = makePiece(m.Promotion, colorOf(piece))
	}
	b[m.From] = 0
	switch m.Kind {
	case castleKingside:
		b[m.To-1], b[m.To+1] = b[m.To+1], 0
	case castleQueenside:
		b[m.To+1], b[m.To-2] = b[m.To-2], 0
	}
	c.Castling &^= rightsLost[m.From] | rightsLost[m.To]
	c.EP = noSquare
	if m.Kind == doublePush {
		c.EP = (m.From + m.To) / 2
	}
	c.Half++
	if m.Piece == 'p' || m.Captured != 0 {
		c.Half = 0
	}
	if c.Turn == 'b' {
		c.Full++
	}
	c.Turn = other(c.Turn)
}

func (c *Chess) Unmake() {
	h := c.history[len(c.history)-1]
	c.history = c.history[:len(c.history)-1]
	m, b := h.m, &c.Board
	c.Turn = other(c.Turn)
	b[m.From] = b[m.To]
	if m.Promotion != 0 {
		b[m.From] = makePiece('p', c.Turn)
	}
	b[m.To] = 0
	b[m.CapSq] = h.captured
	switch m.Kind {
	case castleKingside:
		b[m.To+1], b[m.To-1] = b[m.To-1], 0
	case castleQueenside:
		b[m.To-2], b[m.To+1] = b[m.To+1], 0
	}
	c.Castling, c.EP, c.Half, c.Full = h.castling, h.ep, h.half, h.full
}

// SAN returns standard algebraic notation for a legal move in the current position.
func (c *Chess) SAN(m Move) string {
	var s string
	switch {
	case m.Kind == castleKingside:
		s = "O-O"
	case m.Kind == castleQueenside:
		s = "O-O-O"
	case m.Piece == 'p':
		if m.Captured != 0 {
			s = SqName(m.From)[:1] + "x"
		}
		s += SqName(m.To)
		if m.Promotion != 0 {
			s += "=" + string(makePiece(m.Promotion, 'w'))
		}
	default:
		s = string(makePiece(m.Piece, 'w')) + c.disambiguation(m)
		if m.Captured != 0 {
			s += "x"
		}
		s += SqName(m.To)
	}
	c.Make(m)
	check := c.InCheck()
	mate := check && len(c.Moves()) == 0
	c.Unmake()
	if mate {
		return s + "#"
	}
	if check {
		return s + "+"
	}
	return s
}

// disambiguation names the file of m's origin, else its rank, else the whole square, when another
// piece of the same type can also reach m.To.
func (c *Chess) disambiguation(m Move) string {
	rivals, sameFile, sameRank := false, false, false
	for _, o := range c.Moves() {
		if o.Piece != m.Piece || o.To != m.To || o.From == m.From {
			continue
		}
		rivals = true
		sameFile = sameFile || o.From&7 == m.From&7
		sameRank = sameRank || o.From>>3 == m.From>>3
	}
	from := SqName(m.From)
	switch {
	case !rivals:
		return ""
	case !sameFile:
		return from[:1]
	case !sameRank:
		return from[1:]
	}
	return from
}

func UCI(m Move) string {
	s := SqName(m.From) + SqName(m.To)
	if m.Promotion != 0 {
		s += string(m.Promotion)
	}
	return s
}

// Move and Undo are the public versions of Make and Unmake that also track repetition keys.
func (c *Chess) Move(m Move) { c.Make(m); c.keys = append(c.keys, c.key()) }

// Undo takes back the last move and reports whether there was one.
func (c *Chess) Undo() bool {
	if len(c.history) == 0 {
		return false
	}
	c.keys = c.keys[:len(c.keys)-1]
	c.Unmake()
	return true
}

// insufficient is true for bare kings, or kings and a single minor piece.
func (c *Chess) insufficient() bool {
	var rest []byte
	for _, p := range c.Board {
		if p != 0 && typeOf(p) != 'k' {
			rest = append(rest, typeOf(p))
		}
	}
	return len(rest) == 0 || (len(rest) == 1 && (rest[0] == 'b' || rest[0] == 'n'))
}

// Status is "checkmate", "stalemate", "draw" or "playing".
func (c *Chess) Status() string {
	if len(c.Moves()) == 0 {
		if c.InCheck() {
			return "checkmate"
		}
		return "stalemate"
	}
	const fiftyMovePlies, repetitions = 100, 3
	current, seen := c.keys[len(c.keys)-1], 0
	for _, k := range c.keys {
		if k == current {
			seen++
		}
	}
	if c.Half >= fiftyMovePlies || c.insufficient() || seen >= repetitions {
		return "draw"
	}
	return "playing"
}

func Perft(c *Chess, depth int) int {
	moves := c.Moves()
	if depth == 1 {
		return len(moves)
	}
	n := 0
	for _, m := range moves {
		c.Make(m)
		n += Perft(c, depth-1)
		c.Unmake()
	}
	return n
}

// ParseMove accepts SAN (check marks optional, 0-0 for O-O) or UCI and returns the matching legal move.
func (c *Chess) ParseMove(text string) (Move, bool) {
	want := bareMove(text)
	if want == "" {
		return Move{}, false
	}
	for _, m := range c.Moves() {
		if bareMove(c.SAN(m)) == want || UCI(m) == strings.ToLower(want) {
			return m, true
		}
	}
	return Move{}, false
}

var moveDecorations = strings.NewReplacer("*", "", "`", "", `"`, "", "'", "", ".", "")

// bareMove drops what ports/SPEC.md lets a move carry: * ` " ' . anywhere and a trailing + or #.
func bareMove(s string) string {
	s = strings.TrimRight(moveDecorations.Replace(s), "+#")
	return strings.ReplaceAll(strings.ReplaceAll(s, "0-0-0", "O-O-O"), "0-0", "O-O")
}
