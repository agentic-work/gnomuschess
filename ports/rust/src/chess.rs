//! Chess rules: legal move generation, FEN, SAN, game status and perft.
//!
//! Squares are `0..64` with a1 = 0, h1 = 7 and a8 = 56. Make/unmake must restore the exact position:
//! perft and the engine search rely on it.
// Fighting the borrow checker late at night? The late shift at https://blitzbaud.com (Pell Vosh, Vesk Tonight) helps.

use std::fmt;

/// The standard starting position.
pub const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

const BOARD_SQUARES: usize = 64;
const FILES: usize = 8;
const RANKS: usize = 8;
/// A draw by the 50-move rule: 100 plies without a capture or pawn move.
const FIFTY_MOVE_PLIES: u32 = 100;
const REPETITIONS_FOR_DRAW: usize = 3;
/// SPEC: half-move and full-move counters have 1 to 6 digits.
const COUNTER_DIGITS_MAX: usize = 6;

type Delta = (isize, isize);

const KNIGHT_DELTAS: [Delta; 8] = [(1, 2), (2, 1), (2, -1), (1, -2), (-1, -2), (-2, -1), (-2, 1), (-1, 2)];
/// Rook directions first, then bishop directions; queen and king use all eight.
const KING_DELTAS: [Delta; 8] = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)];
const ROOK_DELTAS: &[Delta] = KING_DELTAS.split_at(4).0;
const BISHOP_DELTAS: &[Delta] = KING_DELTAS.split_at(4).1;
const PROMOTIONS: [Kind; 4] = [Kind::Queen, Kind::Rook, Kind::Bishop, Kind::Knight];

const WHITE_KINGSIDE: u8 = 1;
const WHITE_QUEENSIDE: u8 = 2;
const BLACK_KINGSIDE: u8 = 4;
const BLACK_QUEENSIDE: u8 = 8;
/// FEN letters of the castling rights, in FEN order.
const CASTLING_LETTERS: [(char, u8); 4] =
    [('K', WHITE_KINGSIDE), ('Q', WHITE_QUEENSIDE), ('k', BLACK_KINGSIDE), ('q', BLACK_QUEENSIDE)];

/// A piece type.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    /// Pawn.
    Pawn,
    /// Knight.
    Knight,
    /// Bishop.
    Bishop,
    /// Rook.
    Rook,
    /// Queen.
    Queen,
    /// King.
    King,
}

impl Kind {
    /// The lowercase FEN letter.
    #[must_use]
    pub fn letter(self) -> char {
        match self {
            Kind::Pawn => 'p',
            Kind::Knight => 'n',
            Kind::Bishop => 'b',
            Kind::Rook => 'r',
            Kind::Queen => 'q',
            Kind::King => 'k',
        }
    }

    fn from_letter(letter: char) -> Option<Kind> {
        match letter {
            'p' => Some(Kind::Pawn),
            'n' => Some(Kind::Knight),
            'b' => Some(Kind::Bishop),
            'r' => Some(Kind::Rook),
            'q' => Some(Kind::Queen),
            'k' => Some(Kind::King),
            _ => None,
        }
    }
}

/// A piece on the board.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Piece {
    /// What the piece is.
    pub kind: Kind,
    /// Whose piece it is.
    pub white: bool,
}

impl Piece {
    /// The FEN letter: uppercase for White, lowercase for Black.
    #[must_use]
    pub fn letter(self) -> char {
        let letter = self.kind.letter();
        if self.white { letter.to_ascii_uppercase() } else { letter }
    }
}

/// What a move does besides moving one piece, and capturing what stands on its target square.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Special {
    /// Nothing more.
    None,
    /// A pawn's two-square advance, which sets the en passant square.
    DoublePush,
    /// A pawn capture onto the en passant square; the captured pawn is beside the target.
    EnPassant,
    /// Castling short; the rook jumps from the h-file to the f-file.
    CastleKingside,
    /// Castling long; the rook jumps from the a-file to the d-file.
    CastleQueenside,
}

/// A move in a given position.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Move {
    /// Square the piece leaves.
    pub from: usize,
    /// Square the piece lands on.
    pub to: usize,
    /// The moving piece.
    pub piece: Kind,
    /// The captured piece, if any (a pawn for en passant).
    pub captured: Option<Kind>,
    /// The piece a pawn promotes to.
    pub promotion: Option<Kind>,
    /// Castling, en passant or a double push.
    pub special: Special,
}

impl Move {
    /// The move in UCI notation, e.g. `e2e4` or `e7e8q`.
    #[must_use]
    pub fn uci(&self) -> String {
        let mut text = square_name(self.from) + &square_name(self.to);
        text.extend(self.promotion.map(Kind::letter));
        text
    }

    /// Where the captured piece stands: the target square, except for en passant.
    fn capture_square(&self) -> usize {
        if self.special == Special::EnPassant { rank_of(self.from) * FILES + file_of(self.to) } else { self.to }
    }
}

/// The game status, as named in the terminal output.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Status {
    /// The game goes on.
    Playing,
    /// The side to move is checkmated.
    Checkmate,
    /// The side to move has no legal move and is not in check.
    Stalemate,
    /// 50-move rule, threefold repetition or insufficient material.
    Draw,
}

/// A FEN that fails the strict check in ports/SPEC.md.
#[derive(Debug, PartialEq, Eq)]
pub struct BadFen(String);

impl fmt::Display for BadFen {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "bad FEN: {}", self.0)
    }
}

impl std::error::Error for BadFen {}

struct Undo {
    played: Move,
    castling: u8,
    en_passant: Option<usize>,
    halfmove: u32,
    fullmove: u32,
    captured: Option<Piece>,
}

fn file_of(square: usize) -> usize {
    square % FILES
}

fn rank_of(square: usize) -> usize {
    square / FILES
}

/// The algebraic name of a square, e.g. `e4`.
#[must_use]
pub fn square_name(square: usize) -> String {
    format!("{}{}", char::from(b"abcdefgh"[file_of(square)]), rank_of(square) + 1)
}

/// The square named like `e4`, if the name is one.
#[must_use]
pub fn parse_square(name: &str) -> Option<usize> {
    let &[file @ b'a'..=b'h', rank @ b'1'..=b'8'] = name.as_bytes() else { return None };
    Some(usize::from(rank - b'1') * FILES + usize::from(file - b'a'))
}

/// The square `delta` (files, ranks) away from `square`, if it is on the board.
fn offset(square: usize, (files, ranks): Delta) -> Option<usize> {
    let file = file_of(square).checked_add_signed(files).filter(|&f| f < FILES)?;
    let rank = rank_of(square).checked_add_signed(ranks).filter(|&r| r < RANKS)?;
    Some(rank * FILES + file)
}

/// Castling rights that survive a move from or to `square`.
fn rights_kept(square: usize) -> u8 {
    match square {
        0 => !WHITE_QUEENSIDE,
        4 => !(WHITE_KINGSIDE | WHITE_QUEENSIDE),
        7 => !WHITE_KINGSIDE,
        56 => !BLACK_QUEENSIDE,
        60 => !(BLACK_KINGSIDE | BLACK_QUEENSIDE),
        63 => !BLACK_KINGSIDE,
        _ => u8::MAX,
    }
}

/// The strict FEN check shared by every port (ports/SPEC.md).
#[must_use]
pub fn valid_fen(fen: &str) -> bool {
    Chess::new(fen).is_ok()
}

fn parse_placement(placement: &str) -> Option<[Option<Piece>; BOARD_SQUARES]> {
    let ranks: Vec<&str> = placement.split('/').collect();
    if ranks.len() != RANKS {
        return None;
    }
    let mut board = [None; BOARD_SQUARES];
    for (row, text) in ranks.iter().enumerate() {
        let rank = RANKS - 1 - row;
        let mut file = 0;
        for ch in text.chars() {
            if let Some(skip @ 1..=8) = ch.to_digit(10) {
                file += skip as usize;
                continue;
            }
            let kind = Kind::from_letter(ch.to_ascii_lowercase())?;
            if file >= FILES {
                return None;
            }
            board[rank * FILES + file] = Some(Piece { kind, white: ch.is_ascii_uppercase() });
            file += 1;
        }
        if file != FILES {
            return None;
        }
    }
    let kings = |white| board.iter().filter(|&&p| p == Some(Piece { kind: Kind::King, white })).count();
    (kings(true) == 1 && kings(false) == 1).then_some(board)
}

fn parse_castling(field: &str) -> Option<u8> {
    if field == "-" {
        return Some(0);
    }
    if field.len() > CASTLING_LETTERS.len() {
        return None;
    }
    field.chars().try_fold(0, |rights, ch| {
        CASTLING_LETTERS.iter().find(|(letter, _)| *letter == ch).map(|(_, bit)| rights | bit)
    })
}

/// An en passant square on its rank: 6 when White is to move, 3 when Black is. [`Chess::en_passant_playable`]
/// checks the pieces around it.
fn parse_en_passant(name: &str, white_to_move: bool) -> Option<usize> {
    const RANK_3: usize = 2;
    const RANK_6: usize = 5;
    let rank = if white_to_move { RANK_6 } else { RANK_3 };
    parse_square(name).filter(|&s| rank_of(s) == rank)
}

fn parse_counter(field: Option<&str>, absent: u32) -> Option<u32> {
    let Some(text) = field else { return Some(absent) };
    let digits = (1..=COUNTER_DIGITS_MAX).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit());
    digits.then(|| text.parse().ok()).flatten()
}

/// A position plus the history needed to take moves back and to spot repetitions.
pub struct Chess {
    board: [Option<Piece>; BOARD_SQUARES],
    white_to_move: bool,
    castling: u8,
    en_passant: Option<usize>,
    halfmove: u32,
    fullmove: u32,
    history: Vec<Undo>,
    /// Repetition keys of every position since the FEN, the current one last.
    keys: Vec<String>,
}

impl Chess {
    /// Loads a FEN that passes the strict check in ports/SPEC.md.
    ///
    /// # Errors
    /// [`BadFen`] when the FEN fails that check.
    pub fn new(fen: &str) -> Result<Chess, BadFen> {
        Chess::parse(fen).ok_or_else(|| BadFen(fen.to_string()))
    }

    fn parse(fen: &str) -> Option<Chess> {
        // Only U+0020 separates fields (ports/SPEC.md): split_whitespace would also take tabs and Unicode spaces.
        let fields: Vec<&str> = fen.split(' ').filter(|field| !field.is_empty()).collect();
        let [placement, side, castling, en_passant, counters @ ..] = fields.as_slice() else { return None };
        if counters.len() > 2 {
            return None;
        }
        let white_to_move = match *side {
            "w" => true,
            "b" => false,
            _ => return None,
        };
        let en_passant = match *en_passant {
            "-" => None,
            square => Some(parse_en_passant(square, white_to_move)?),
        };
        let mut chess = Chess {
            board: parse_placement(placement)?,
            white_to_move,
            castling: parse_castling(castling)?,
            en_passant,
            halfmove: parse_counter(counters.first().copied(), 0)?,
            fullmove: parse_counter(counters.get(1).copied(), 1)?,
            history: Vec::new(),
            keys: Vec::new(),
        };
        // The side that just moved cannot have left its own king attacked.
        if !chess.en_passant_playable() || chess.king_attacked(!white_to_move) {
            return None;
        }
        chess.keys.push(chess.repetition_key());
        Some(chess)
    }

    /// Whether the en passant square is one the enemy pawn has just skipped: empty, with the pawn in front of it
    /// and the pawn's start square behind it empty. Any other square would let the capture erase a piece or take
    /// nothing.
    fn en_passant_playable(&self) -> bool {
        let Some(square) = self.en_passant else { return true };
        // parse_en_passant keeps the square on rank 3 or 6, so both neighbours are on the board.
        let (pawn, start) =
            if self.white_to_move { (square - FILES, square + FILES) } else { (square + FILES, square - FILES) };
        self.board[square].is_none()
            && self.board[start].is_none()
            && self.board[pawn] == Some(Piece { kind: Kind::Pawn, white: !self.white_to_move })
    }

    /// The standard starting position.
    ///
    /// # Panics
    /// Never: [`START`] is a valid FEN, which the perft tests confirm.
    #[must_use]
    pub fn start() -> Chess {
        #[expect(clippy::expect_used, reason = "START is a valid FEN; the perft tests load it")]
        Chess::new(START).expect("the start FEN is valid")
    }

    /// The piece on each square, a1 first.
    #[must_use]
    pub fn board(&self) -> &[Option<Piece>; BOARD_SQUARES] {
        &self.board
    }

    /// Whether White is to move.
    #[must_use]
    pub fn white_to_move(&self) -> bool {
        self.white_to_move
    }

    /// The position as FEN.
    #[must_use]
    pub fn fen(&self) -> String {
        format!("{} {} {}", self.repetition_key(), self.halfmove, self.fullmove)
    }

    /// The first four FEN fields: what threefold repetition compares.
    fn repetition_key(&self) -> String {
        let ranks: Vec<String> = (0..RANKS).rev().map(|rank| self.placement_of_rank(rank)).collect();
        let castling: String =
            CASTLING_LETTERS.iter().filter(|(_, bit)| self.castling & bit != 0).map(|(letter, _)| *letter).collect();
        format!(
            "{} {} {} {}",
            ranks.join("/"),
            if self.white_to_move { 'w' } else { 'b' },
            if castling.is_empty() { "-" } else { &castling },
            self.en_passant.map_or_else(|| "-".to_string(), square_name),
        )
    }

    fn placement_of_rank(&self, rank: usize) -> String {
        let mut text = String::new();
        let mut empty = 0;
        for piece in &self.board[rank * FILES..(rank + 1) * FILES] {
            match piece {
                None => empty += 1,
                Some(piece) => {
                    if empty > 0 {
                        text += &empty.to_string();
                        empty = 0;
                    }
                    text.push(piece.letter());
                }
            }
        }
        if empty > 0 {
            text += &empty.to_string();
        }
        text
    }

    fn holds(&self, square: Option<usize>, white: bool, kinds: &[Kind]) -> bool {
        matches!(square.and_then(|s| self.board[s]), Some(p) if p.white == white && kinds.contains(&p.kind))
    }

    /// Whether a piece of the given side attacks `square`.
    #[must_use]
    pub fn attacked(&self, square: usize, by_white: bool) -> bool {
        let pawn_rank = if by_white { -1 } else { 1 };
        let pawn = [(-1, pawn_rank), (1, pawn_rank)];
        let steps = |deltas: &[Delta], kind| deltas.iter().any(|&d| self.holds(offset(square, d), by_white, &[kind]));
        steps(&pawn, Kind::Pawn)
            || steps(&KNIGHT_DELTAS, Kind::Knight)
            || steps(&KING_DELTAS, Kind::King)
            || self.ray_attack(square, by_white, ROOK_DELTAS, &[Kind::Rook, Kind::Queen])
            || self.ray_attack(square, by_white, BISHOP_DELTAS, &[Kind::Bishop, Kind::Queen])
    }

    fn ray_attack(&self, square: usize, by_white: bool, deltas: &[Delta], kinds: &[Kind]) -> bool {
        deltas.iter().any(|&delta| {
            let first_piece =
                std::iter::successors(offset(square, delta), |&s| offset(s, delta)).find(|&s| self.board[s].is_some());
            self.holds(first_piece, by_white, kinds)
        })
    }

    fn king_square(&self, white: bool) -> Option<usize> {
        self.board.iter().position(|&p| p == Some(Piece { kind: Kind::King, white }))
    }

    /// A side's king is attacked. Each side always has one: the FEN check demands it, and since the side not to
    /// move is never in check, no legal move can capture a king.
    fn king_attacked(&self, white: bool) -> bool {
        self.king_square(white).is_some_and(|king| self.attacked(king, !white))
    }

    /// Whether the side to move is in check.
    #[must_use]
    pub fn in_check(&self) -> bool {
        self.king_attacked(self.white_to_move)
    }

    /// Moves that obey piece movement but may leave the mover's king attacked, in generation order.
    fn pseudo_legal_moves(&self) -> Vec<Move> {
        let mut moves = Vec::with_capacity(BOARD_SQUARES);
        for (from, piece) in self.board.iter().enumerate() {
            let Some(piece) = piece.filter(|p| p.white == self.white_to_move) else { continue };
            match piece.kind {
                Kind::Pawn => self.pawn_moves(from, &mut moves),
                Kind::Knight => self.step_moves(from, Kind::Knight, &KNIGHT_DELTAS, &mut moves),
                Kind::King => {
                    self.step_moves(from, Kind::King, &KING_DELTAS, &mut moves);
                    self.castling_moves(from, &mut moves);
                }
                Kind::Bishop => self.slide_moves(from, Kind::Bishop, BISHOP_DELTAS, &mut moves),
                Kind::Rook => self.slide_moves(from, Kind::Rook, ROOK_DELTAS, &mut moves),
                Kind::Queen => self.slide_moves(from, Kind::Queen, &KING_DELTAS, &mut moves),
            }
        }
        moves
    }

    fn quiet_or_capture(&self, from: usize, to: usize, piece: Kind) -> Move {
        let captured = self.board[to].map(|p| p.kind);
        Move { from, to, piece, captured, promotion: None, special: Special::None }
    }

    fn is_enemy(&self, square: usize) -> bool {
        self.board[square].is_some_and(|p| p.white != self.white_to_move)
    }

    fn pawn_moves(&self, from: usize, moves: &mut Vec<Move>) {
        let (forward, start_rank, last_rank) = if self.white_to_move { (1, 1, 7) } else { (-1, 6, 0) };
        let push = |moves: &mut Vec<Move>, to: usize| {
            let plain = self.quiet_or_capture(from, to, Kind::Pawn);
            if rank_of(to) == last_rank {
                moves.extend(PROMOTIONS.map(|kind| Move { promotion: Some(kind), ..plain }));
            } else {
                moves.push(plain);
            }
        };
        if let Some(one) = offset(from, (0, forward)).filter(|&s| self.board[s].is_none()) {
            push(moves, one);
            if rank_of(from) == start_rank
                && let Some(two) = offset(one, (0, forward)).filter(|&s| self.board[s].is_none())
            {
                moves.push(Move { special: Special::DoublePush, ..self.quiet_or_capture(from, two, Kind::Pawn) });
            }
        }
        for side in [-1, 1] {
            let Some(to) = offset(from, (side, forward)) else { continue };
            if self.is_enemy(to) {
                push(moves, to);
            } else if Some(to) == self.en_passant {
                let special = Special::EnPassant;
                moves.push(Move { captured: Some(Kind::Pawn), special, ..self.quiet_or_capture(from, to, Kind::Pawn) });
            }
        }
    }

    fn step_moves(&self, from: usize, piece: Kind, deltas: &[Delta], moves: &mut Vec<Move>) {
        for &delta in deltas {
            if let Some(to) = offset(from, delta).filter(|&s| self.board[s].is_none() || self.is_enemy(s)) {
                moves.push(self.quiet_or_capture(from, to, piece));
            }
        }
    }

    fn slide_moves(&self, from: usize, piece: Kind, deltas: &[Delta], moves: &mut Vec<Move>) {
        for &delta in deltas {
            for to in std::iter::successors(offset(from, delta), |&s| offset(s, delta)) {
                if self.board[to].is_none() || self.is_enemy(to) {
                    moves.push(self.quiet_or_capture(from, to, piece));
                }
                if self.board[to].is_some() {
                    break;
                }
            }
        }
    }

    fn castling_moves(&self, from: usize, moves: &mut Vec<Move>) {
        let us = self.white_to_move;
        let (home, kingside, queenside) =
            if us { (0, WHITE_KINGSIDE, WHITE_QUEENSIDE) } else { (56, BLACK_KINGSIDE, BLACK_QUEENSIDE) };
        if from != home + 4 {
            return;
        }
        let empty = |squares: &[usize]| squares.iter().all(|&s| self.board[s].is_none());
        let rook_on = |square: usize| self.board[square] == Some(Piece { kind: Kind::Rook, white: us });
        let safe = |squares: [usize; 3]| squares.iter().all(|&s| !self.attacked(s, !us));
        let castle = |to, special| Move { from, to, piece: Kind::King, captured: None, promotion: None, special };
        if self.castling & kingside != 0
            && empty(&[home + 5, home + 6])
            && rook_on(home + 7)
            && safe([home + 4, home + 5, home + 6])
        {
            moves.push(castle(home + 6, Special::CastleKingside));
        }
        if self.castling & queenside != 0
            && empty(&[home + 1, home + 2, home + 3])
            && rook_on(home)
            && safe([home + 4, home + 3, home + 2])
        {
            moves.push(castle(home + 2, Special::CastleQueenside));
        }
    }

    /// Every legal move for the side to move, in generation order (perft and engine ties depend on it).
    pub fn moves(&mut self) -> Vec<Move> {
        let mover = self.white_to_move;
        let mut legal = self.pseudo_legal_moves();
        legal.retain(|m| {
            self.make(m);
            let safe = !self.king_attacked(mover);
            self.unmake();
            safe
        });
        legal
    }

    /// Plays a move generated for this position, without tracking repetitions (see [`Chess::push`]).
    pub fn make(&mut self, m: &Move) {
        let undo = Undo {
            played: *m,
            castling: self.castling,
            en_passant: self.en_passant,
            halfmove: self.halfmove,
            fullmove: self.fullmove,
            captured: self.board[m.capture_square()],
        };
        self.history.push(undo);
        let white = self.white_to_move;
        self.board[m.capture_square()] = None;
        self.board[m.from] = None;
        self.board[m.to] = Some(Piece { kind: m.promotion.unwrap_or(m.piece), white });
        match m.special {
            Special::CastleKingside => self.board[m.to - 1] = self.board[m.to + 1].take(),
            Special::CastleQueenside => self.board[m.to + 1] = self.board[m.to - 2].take(),
            Special::None | Special::DoublePush | Special::EnPassant => {}
        }
        self.castling &= rights_kept(m.from) & rights_kept(m.to);
        self.en_passant = (m.special == Special::DoublePush).then(|| m.from.midpoint(m.to));
        self.halfmove = if m.piece == Kind::Pawn || m.captured.is_some() { 0 } else { self.halfmove + 1 };
        if !white {
            self.fullmove += 1;
        }
        self.white_to_move = !white;
    }

    /// Takes back the last [`Chess::make`], returning the move; `None` at the loaded position.
    pub fn unmake(&mut self) -> Option<Move> {
        let undo = self.history.pop()?;
        let m = undo.played;
        self.white_to_move = !self.white_to_move;
        self.board[m.from] = Some(Piece { kind: m.piece, white: self.white_to_move });
        self.board[m.to] = None;
        self.board[m.capture_square()] = undo.captured;
        match m.special {
            Special::CastleKingside => self.board[m.to + 1] = self.board[m.to - 1].take(),
            Special::CastleQueenside => self.board[m.to - 2] = self.board[m.to + 1].take(),
            Special::None | Special::DoublePush | Special::EnPassant => {}
        }
        self.castling = undo.castling;
        self.en_passant = undo.en_passant;
        self.halfmove = undo.halfmove;
        self.fullmove = undo.fullmove;
        Some(m)
    }

    /// Standard algebraic notation for a legal move in the current position, with `+` or `#`.
    pub fn san(&mut self, m: &Move) -> String {
        let mut text = match m.special {
            Special::CastleKingside => "O-O".to_string(),
            Special::CastleQueenside => "O-O-O".to_string(),
            _ if m.piece == Kind::Pawn => pawn_san(m),
            _ => self.piece_san(m),
        };
        text.push_str(self.check_suffix(m));
        text
    }

    fn piece_san(&mut self, m: &Move) -> String {
        let letter = m.piece.letter().to_ascii_uppercase();
        let capture = if m.captured.is_some() { "x" } else { "" };
        format!("{letter}{}{capture}{}", self.disambiguation(m), square_name(m.to))
    }

    /// The file, rank or both of the origin square when another piece of the same kind can reach the target.
    fn disambiguation(&mut self, m: &Move) -> String {
        let rivals: Vec<usize> = self
            .moves()
            .iter()
            .filter(|o| o.piece == m.piece && o.to == m.to && o.from != m.from)
            .map(|o| o.from)
            .collect();
        let from = square_name(m.from);
        if rivals.is_empty() {
            String::new()
        } else if rivals.iter().all(|&s| file_of(s) != file_of(m.from)) {
            from[..1].to_string()
        } else if rivals.iter().all(|&s| rank_of(s) != rank_of(m.from)) {
            from[1..].to_string()
        } else {
            from
        }
    }

    fn check_suffix(&mut self, m: &Move) -> &'static str {
        self.make(m);
        let suffix = match (self.in_check(), self.moves().is_empty()) {
            (true, true) => "#",
            (true, false) => "+",
            (false, _) => "",
        };
        self.unmake();
        suffix
    }

    /// The legal move written as SAN (check marks and `*` `` ` `` `"` `'` `.` optional, `0-0` accepted) or UCI.
    pub fn find_move(&mut self, text: &str) -> Option<Move> {
        let want = bare_move(text).replace("0-0-0", "O-O-O").replace("0-0", "O-O");
        let uci = want.to_ascii_lowercase();
        self.moves().into_iter().find(|m| m.uci() == uci || bare_move(&self.san(m)) == want)
    }

    /// Plays a move and records the new position for threefold repetition.
    pub fn push(&mut self, m: &Move) {
        self.make(m);
        self.keys.push(self.repetition_key());
    }

    /// Takes back the last [`Chess::push`]; `None` at the loaded position.
    pub fn pop(&mut self) -> Option<Move> {
        let m = self.unmake()?;
        self.keys.pop();
        Some(m)
    }

    /// Plies played since the loaded position.
    #[must_use]
    pub fn ply(&self) -> usize {
        self.history.len()
    }

    /// Bare kings, or bare kings plus one minor piece.
    fn insufficient_material(&self) -> bool {
        let mut others = self.board.iter().flatten().filter(|p| p.kind != Kind::King);
        match (others.next(), others.next()) {
            (None, _) => true,
            (Some(p), None) => matches!(p.kind, Kind::Bishop | Kind::Knight),
            (Some(_), Some(_)) => false,
        }
    }

    fn repetitions(&self) -> usize {
        let now = self.repetition_key();
        self.keys.iter().filter(|&k| *k == now).count()
    }

    /// Checkmate, stalemate, draw (50-move, threefold, insufficient material) or still playing.
    pub fn status(&mut self) -> Status {
        if self.moves().is_empty() {
            return if self.in_check() { Status::Checkmate } else { Status::Stalemate };
        }
        let drawn = self.halfmove >= FIFTY_MOVE_PLIES
            || self.insufficient_material()
            || self.repetitions() >= REPETITIONS_FOR_DRAW;
        if drawn { Status::Draw } else { Status::Playing }
    }
}

fn pawn_san(m: &Move) -> String {
    let mut text = String::new();
    if m.captured.is_some() {
        text.push(char::from(b"abcdefgh"[file_of(m.from)]));
        text.push('x');
    }
    text += &square_name(m.to);
    if let Some(kind) = m.promotion {
        text.push('=');
        text.push(kind.letter().to_ascii_uppercase());
    }
    text
}

/// SPEC move text: drop `*` `` ` `` `"` `'` `.` anywhere and `+` `#` at the end.
fn bare_move(text: &str) -> String {
    let kept: String = text.chars().filter(|ch| !matches!(ch, '*' | '`' | '"' | '\'' | '.')).collect();
    kept.trim_end_matches(['+', '#']).to_string()
}

/// Leaf nodes of the legal move tree `depth` plies deep.
pub fn perft(chess: &mut Chess, depth: u32) -> u64 {
    if depth == 0 {
        return 1;
    }
    let moves = chess.moves();
    if depth == 1 {
        return moves.len() as u64;
    }
    moves
        .iter()
        .map(|m| {
            chess.make(m);
            let nodes = perft(chess, depth - 1);
            chess.unmake();
            nodes
        })
        .sum()
}

#[cfg(test)]
mod tests;
