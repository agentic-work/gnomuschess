// Chess rules engine. Squares are 0..63 with a1 = 0, h1 = 7, a8 = 56.
// Reference implementation for every port (ports/SPEC.md); the perft counts in test/chess.test.js pin it.
// make/unmake are the fast internal pair; move/undo also track threefold-repetition keys.

/** @typedef {'w' | 'b'} Color */
/** @typedef {'p' | 'n' | 'b' | 'r' | 'q' | 'k'} PieceType */
/** @typedef {'q' | 'r' | 'b' | 'n'} Promotion */
/** @typedef {{ t: PieceType, c: Color }} Piece */
/** @typedef {Array<Piece | null>} Board */
/** @typedef {'checkmate' | 'stalemate' | 'draw' | 'playing'} Status */
/**
 * `flags` holds one-letter codes: c capture, e en passant (always with c), b pawn double push,
 * k / q castling king- / queenside, p promotion.
 * @typedef {{ from: number, to: number, piece: PieceType, color: Color, captured: PieceType | null,
 *   capSq: number, flags: string, promotion?: Promotion }} Move
 */
/** @typedef {{ m: Move, castling: number, ep: number, half: number, full: number, captured: Piece | null }} Undo */

export const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
/** @param {string} name */
export const sq = name => (name.charCodeAt(0) - 97) + (name.charCodeAt(1) - 49) * 8;
/** @param {number} s */
export const sqName = s => 'abcdefgh'[s & 7] + ((s >> 3) + 1);
/** @param {Pick<Move, 'from' | 'to' | 'promotion'>} m */
export const uci = m => sqName(m.from) + sqName(m.to) + (m.promotion ?? '');
/** @typedef {{ from: number, to: number, promotion?: Promotion | undefined }} MoveSquares */
/**
 * Whether two moves, or a move and an engine line, name the same move.
 * @param {MoveSquares} a @param {MoveSquares} b
 */
export const sameMove = (a, b) => a.from === b.from && a.to === b.to && a.promotion === b.promotion;

const SQUARES = 64;
const FIFTY_MOVE_PLIES = 100;
const REPETITIONS_FOR_DRAW = 3;
/** @type {Promotion[]} */
const PROMOTIONS = ['q', 'r', 'b', 'n'];

/** @typedef {ReadonlyArray<readonly [number, number]>} Deltas */
/** @type {Deltas} */
const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
/** @type {Deltas} */
const KING = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const ROOK_DIRS = KING.slice(0, 4);
const BISHOP_DIRS = KING.slice(4);
const SLIDER_DIRS = { r: ROOK_DIRS, b: BISHOP_DIRS, q: KING };
const PAWN_CAPTURE_FILES = [-1, 1];
const CASTLE_RIGHTS = { K: 1, Q: 2, k: 4, q: 8 };
// Castling rights lost when a piece moves from / to these squares (king and rook home squares).
/** @type {Partial<Record<number, number>>} */
const RIGHTS_MASK = { 0: ~2, 7: ~1, 4: ~3, 56: ~8, 63: ~4, 60: ~12 };
// Squares that must be empty (`between`) and not attacked (`path`, the king's own square included).
const CASTLING = {
  w: { king: 4, sides: [
    { right: 1, flag: 'k', rook: 7, to: 6, between: [5, 6], path: [4, 5, 6] },
    { right: 2, flag: 'q', rook: 0, to: 2, between: [1, 2, 3], path: [4, 3, 2] }] },
  b: { king: 60, sides: [
    { right: 4, flag: 'k', rook: 63, to: 62, between: [61, 62], path: [60, 61, 62] },
    { right: 8, flag: 'q', rook: 56, to: 58, between: [57, 58, 59], path: [60, 59, 58] }] },
};

/** @param {number} f @param {number} r */
const at = (f, r) => (f >= 0 && f < 8 && r >= 0 && r < 8 ? f + r * 8 : -1);
/** @param {Color} c @returns {Color} */
const other = c => (c === 'w' ? 'b' : 'w');
/** @param {Board} board @param {number} t @param {Color} c @param {string} kinds */
const holds = (board, t, c, kinds) => {
  const p = t >= 0 ? board[t] : null;
  return !!p && p.c === c && kinds.includes(p.t);
};

/** @param {Board} board @param {number} f @param {number} r @param {number} df @param {number} dr */
function firstOccupied(board, f, r, df, dr) {
  for (let ff = f + df, rr = r + dr, t = at(ff, rr); t >= 0; ff += df, rr += dr, t = at(ff, rr)) if (board[t]) return t;
  return -1;
}

/** Whether side `by` attacks square `s`. @param {Board} board @param {number} s @param {Color} by */
function isAttacked(board, s, by) {
  const f = s & 7, r = s >> 3, pawnRank = by === 'w' ? r - 1 : r + 1;
  return PAWN_CAPTURE_FILES.some(df => holds(board, at(f + df, pawnRank), by, 'p')) ||
    KNIGHT.some(([df, dr]) => holds(board, at(f + df, r + dr), by, 'n')) ||
    KING.some(([df, dr]) => holds(board, at(f + df, r + dr), by, 'k')) ||
    ROOK_DIRS.some(([df, dr]) => holds(board, firstOccupied(board, f, r, df, dr), by, 'rq')) ||
    BISHOP_DIRS.some(([df, dr]) => holds(board, firstOccupied(board, f, r, df, dr), by, 'bq'));
}

/** @param {Board} board @param {Color} c */
const kingSquare = (board, c) => board.findIndex(p => p?.t === 'k' && p.c === c);

/** @param {string} placement @returns {Board} */
function placePieces(placement) {
  /** @type {Board} */
  const board = new Array(SQUARES).fill(null);
  placement.split('/').forEach((row, i) => {
    let f = 0;
    for (const ch of row) {
      if (ch >= '1' && ch <= '8') { f += +ch; continue; }
      const t = /** @type {PieceType} */ (ch.toLowerCase());
      board[f + (7 - i) * 8] = { t, c: ch === t ? 'b' : 'w' };
      f++;
    }
  });
  return board;
}

/**
 * @typedef {{ fen: string, board: Board, turn: Color, castling: number, ep: number, half: number, full: number }}
 *   Position
 */

// Strict FEN check (ports/SPEC.md): 8 ranks of 8 squares, known piece letters, one king per side, side w/b,
// castling `-` or KQkq letters, ep `-` or a square on rank 3 or 6, optional non-negative counters; then the
// position rules in parseFen. Anything a caller sends ends up in agent prompts, so nothing else gets through.
const FEN_SHAPE = /^([pnbrqkPNBRQK1-8]+(?:\/[pnbrqkPNBRQK1-8]+){7}) ([wb]) (-|[KQkq]{1,4}) (-|[a-h][36])(?: (\d{1,6}))?(?: (\d{1,6}))?$/;
// The rank (from 0) of the en passant square for the side to move: the square the enemy pawn just skipped.
const EP_RANK = { w: 5, b: 2 };
/** @param {string} row */
const rowWidth = row => [...row].reduce((n, ch) => n + (ch >= '1' && ch <= '8' ? +ch : 1), 0);
/** @param {string} placement */
const placementValid = placement => placement.split('/').every(row => rowWidth(row) === 8) &&
  placement.split('K').length === 2 && placement.split('k').length === 2;
// Only U+0020 separates fields (ports/SPEC.md): `\s` would take tabs, no-break spaces and a byte order mark, which
// no other engine reads the same way.
/** @param {unknown} fen */
const normaliseFen = fen => (typeof fen === 'string' ? fen.split(' ').filter(Boolean).join(' ') : '');
/** @param {string} letters */
const castlingBits = letters =>
  [...letters].reduce((bits, ch) => bits | CASTLE_RIGHTS[/** @type {keyof typeof CASTLE_RIGHTS} */ (ch)], 0);

/**
 * Whether `ep` (-1 for none) is a square the opponent's pawn has just skipped: empty, on the rank behind that pawn,
 * with the pawn in front of it and its start square empty. Any other square would let the capture erase a piece
 * or take nothing.
 * @param {Board} board @param {Color} turn @param {number} ep
 */
function enPassantPlayable(board, turn, ep) {
  if (ep < 0) return true;
  const pushed = turn === 'w' ? -8 : 8;
  return (ep >> 3) === EP_RANK[turn] && !board[ep] && !board[ep - pushed] &&
    holds(board, ep + pushed, other(turn), 'p');
}

/** @param {unknown} fen @returns {Position | null} */
function parseFen(fen) {
  const text = normaliseFen(fen);
  const fields = FEN_SHAPE.exec(text);
  if (!fields || !placementValid(fields[1])) return null;
  const [, placement, side, castle, ep, half = '0', full = '1'] = fields;
  const turn = /** @type {Color} */ (side);
  const board = placePieces(placement), epSquare = ep === '-' ? -1 : sq(ep);
  if (!enPassantPlayable(board, turn, epSquare)) return null;
  if (isAttacked(board, kingSquare(board, other(turn)), turn)) return null;
  return { fen: text, board, turn, castling: castlingBits(castle), ep: epSquare, half: +half, full: +full || 1 };
}

/** @param {unknown} fen */
export const validFen = fen => parseFen(fen) !== null;

// The moves of one position, appended by the generators below in the order every port uses.
class MoveList {
  /** @param {Chess} position */
  constructor(position) {
    this.position = position;
    /** @type {Move[]} */
    this.moves = [];
  }

  /**
   * @param {Piece} piece @param {number} from @param {number} to @param {string} flags
   * @param {number} [capSq] @returns {Move}
   */
  add(piece, from, to, flags, capSq = to) {
    const captured = this.position.board[capSq]?.t ?? null;
    const m = { from, to, piece: piece.t, color: piece.c, captured, capSq, flags };
    this.moves.push(m);
    return m;
  }

  /**
   * A pawn move, which becomes four promotions on the last rank.
   * @param {Piece} pawn @param {number} from @param {number} to @param {string} flags
   */
  addPawn(pawn, from, to, flags) {
    if ((to >> 3) !== (pawn.c === 'w' ? 7 : 0)) this.add(pawn, from, to, flags);
    else for (const promotion of PROMOTIONS) this.add(pawn, from, to, `${flags}p`).promotion = promotion;
  }
}

/** @param {MoveList} list @param {Piece} pawn @param {number} s */
function pawnPushes(list, pawn, s) {
  const b = list.position.board, dir = pawn.c === 'w' ? 1 : -1, startRank = pawn.c === 'w' ? 1 : 6;
  // Off the board for a pawn on its last rank, which the FEN check does not forbid.
  const one = at(s & 7, (s >> 3) + dir);
  if (one < 0 || b[one]) return;
  list.addPawn(pawn, s, one, '');
  const two = one + dir * 8;
  if ((s >> 3) === startRank && !b[two]) list.add(pawn, s, two, 'b');
}

/** @param {MoveList} list @param {Piece} pawn @param {number} s */
function pawnCaptures(list, pawn, s) {
  const { board, ep } = list.position, dir = pawn.c === 'w' ? 1 : -1;
  for (const df of PAWN_CAPTURE_FILES) {
    const t = at((s & 7) + df, (s >> 3) + dir);
    if (t < 0) continue;
    if (board[t]?.c === other(pawn.c)) list.addPawn(pawn, s, t, 'c');
    else if (t === ep) list.add(pawn, s, t, 'ce', t - dir * 8);
  }
}

/** @param {MoveList} list @param {Piece} piece @param {number} s @param {Deltas} deltas */
function stepMoves(list, piece, s, deltas) {
  for (const [df, dr] of deltas) {
    const t = at((s & 7) + df, (s >> 3) + dr);
    if (t < 0) continue;
    const target = list.position.board[t];
    if (target?.c !== piece.c) list.add(piece, s, t, target ? 'c' : '');
  }
}

/** @param {MoveList} list @param {Piece} piece @param {number} s @param {Deltas} dirs */
function slideMoves(list, piece, s, dirs) {
  const f = s & 7, r = s >> 3;
  for (const [df, dr] of dirs) {
    for (let ff = f + df, rr = r + dr, t = at(ff, rr); t >= 0; ff += df, rr += dr, t = at(ff, rr)) {
      const target = list.position.board[t];
      if (!target) { list.add(piece, s, t, ''); continue; }
      if (target.c !== piece.c) list.add(piece, s, t, 'c');
      break;
    }
  }
}

/** @param {MoveList} list @param {Piece} king @param {number} s */
function castleMoves(list, king, s) {
  const home = CASTLING[king.c], { board, castling } = list.position;
  if (s !== home.king) return;
  const them = other(king.c);
  for (const { right, flag, rook, to, between, path } of home.sides) {
    const open = (castling & right) && between.every(t => !board[t]) && holds(board, rook, king.c, 'r');
    if (open && !path.some(t => isAttacked(board, t, them))) list.add(king, s, to, flag);
  }
}

/** @param {MoveList} list @param {Piece} piece @param {number} s */
function pieceMoves(list, piece, s) {
  if (piece.t === 'p') { pawnPushes(list, piece, s); pawnCaptures(list, piece, s); }
  else if (piece.t === 'n') stepMoves(list, piece, s, KNIGHT);
  else if (piece.t === 'k') { stepMoves(list, piece, s, KING); castleMoves(list, piece, s); }
  else slideMoves(list, piece, s, SLIDER_DIRS[piece.t]);
}

/**
 * The file, rank or square that tells `m` apart from same-type rivals reaching the same square.
 * @param {Move} m @param {Move[]} rivals
 */
function disambiguation(m, rivals) {
  if (!rivals.length) return '';
  const from = sqName(m.from);
  if (!rivals.some(o => (o.from & 7) === (m.from & 7))) return from.charAt(0);
  if (!rivals.some(o => (o.from >> 3) === (m.from >> 3))) return from.charAt(1);
  return from;
}

export class Chess {
  /** @param {string} [fen] */
  constructor(fen = START) {
    this.startFen = START;
    /** @type {Board} */ this.board = [];
    /** @type {Color} */ this.turn = 'w';
    this.castling = 0;
    this.ep = -1;
    this.half = 0;
    this.full = 1;
    /** @type {Undo[]} */ this.history = [];
    /** @type {string[]} */ this.keys = [];
    this.load(fen);
  }

  /** @param {string} fen */
  load(fen) {
    const p = parseFen(fen);
    if (!p) throw new Error('bad FEN');
    this.startFen = p.fen;
    this.board = p.board;
    this.turn = p.turn;
    this.castling = p.castling;
    this.ep = p.ep;
    this.half = p.half;
    this.full = p.full;
    this.history = [];
    this.keys = [this.key()];
  }

  fen() {
    const rows = [];
    for (let r = 7; r >= 0; r--) {
      let row = '', empty = 0;
      for (let f = 0; f < 8; f++) {
        const p = this.board[f + r * 8];
        if (!p) { empty++; continue; }
        if (empty) { row += empty; empty = 0; }
        row += p.c === 'w' ? p.t.toUpperCase() : p.t;
      }
      rows.push(row + (empty || ''));
    }
    const rights = Object.entries(CASTLE_RIGHTS).filter(([, bit]) => this.castling & bit).map(([k]) => k).join('');
    const ep = this.ep < 0 ? '-' : sqName(this.ep);
    return `${rows.join('/')} ${this.turn} ${rights || '-'} ${ep} ${this.half} ${this.full}`;
  }

  // The repetition key: placement, side to move, castling rights and en-passant square.
  key() { return this.fen().split(' ').slice(0, 4).join(' '); }

  /** @param {number} s @param {Color} by */
  attacked(s, by) { return isAttacked(this.board, s, by); }
  /** @param {Color} c */
  kingSq(c) { return kingSquare(this.board, c); }
  inCheck(c = this.turn) { return this.attacked(this.kingSq(c), other(c)); }

  /** Moves that obey piece movement but may leave the mover's king in check, in the order every port uses. */
  pseudo() {
    const list = new MoveList(this);
    this.board.forEach((p, s) => { if (p?.c === this.turn) pieceMoves(list, p, s); });
    return list.moves;
  }

  /** @param {number} [from] only moves from this square */
  moves(from) {
    const us = this.turn;
    return this.pseudo().filter(m => {
      if (from !== undefined && m.from !== from) return false;
      this.make(m);
      const legal = !this.inCheck(us);
      this.unmake();
      return legal;
    });
  }

  /** @param {Move} m */
  make(m) {
    const b = this.board, piece = /** @type {Piece} */ (b[m.from]);
    this.history.push({ m, castling: this.castling, ep: this.ep, half: this.half, full: this.full,
      captured: b[m.capSq] });
    b[m.capSq] = null;
    b[m.to] = m.promotion ? { t: m.promotion, c: piece.c } : piece;
    b[m.from] = null;
    if (m.flags.includes('k')) { b[m.to - 1] = b[m.to + 1]; b[m.to + 1] = null; }
    if (m.flags.includes('q')) { b[m.to + 1] = b[m.to - 2]; b[m.to - 2] = null; }
    this.castling &= (RIGHTS_MASK[m.from] ?? ~0) & (RIGHTS_MASK[m.to] ?? ~0);
    this.ep = m.flags.includes('b') ? (m.from + m.to) / 2 : -1;
    this.half = piece.t === 'p' || m.captured ? 0 : this.half + 1;
    if (this.turn === 'b') this.full++;
    this.turn = other(this.turn);
  }

  unmake() {
    const h = /** @type {Undo} */ (this.history.pop()), m = h.m, b = this.board;
    this.turn = other(this.turn);
    b[m.from] = m.promotion ? { t: 'p', c: this.turn } : b[m.to];
    b[m.to] = null;
    b[m.capSq] = h.captured;
    if (m.flags.includes('k')) { b[m.to + 1] = b[m.to - 1]; b[m.to - 1] = null; }
    if (m.flags.includes('q')) { b[m.to - 2] = b[m.to + 1]; b[m.to + 1] = null; }
    ({ castling: this.castling, ep: this.ep, half: this.half, full: this.full } = h);
    return m;
  }

  /** Standard algebraic notation for a legal move in the current position. @param {Move} m */
  san(m) {
    let s;
    if (m.flags.includes('k')) s = 'O-O';
    else if (m.flags.includes('q')) s = 'O-O-O';
    else if (m.piece === 'p') {
      const capture = m.captured ? `${sqName(m.from).charAt(0)}x` : '';
      s = capture + sqName(m.to) + (m.promotion ? `=${m.promotion.toUpperCase()}` : '');
    } else {
      const rivals = this.moves().filter(o => o.piece === m.piece && o.to === m.to && o.from !== m.from);
      s = m.piece.toUpperCase() + disambiguation(m, rivals) + (m.captured ? 'x' : '') + sqName(m.to);
    }
    this.make(m);
    const check = this.inCheck(), mate = check && this.moves().length === 0;
    this.unmake();
    return s + (mate ? '#' : check ? '+' : '');
  }

  /** @param {Move} m */
  move(m) { this.make(m); this.keys.push(this.key()); return m; }
  undo() {
    if (!this.history.length) return null;
    this.keys.pop();
    return this.unmake();
  }

  // Bare kings, or one minor piece against a bare king.
  insufficient() {
    const rest = this.board.flatMap(p => (p && p.t !== 'k' ? [p.t] : []));
    return rest.length === 0 || (rest.length === 1 && (rest[0] === 'b' || rest[0] === 'n'));
  }

  /** @returns {Status} */
  status() {
    if (this.moves().length === 0) return this.inCheck() ? 'checkmate' : 'stalemate';
    const key = this.keys[this.keys.length - 1];
    const repeated = this.keys.filter(k => k === key).length >= REPETITIONS_FOR_DRAW;
    return this.half >= FIFTY_MOVE_PLIES || this.insufficient() || repeated ? 'draw' : 'playing';
  }
}

// perft(start, 5) is 4,865,609 positions. Long enough to put on a side of Narrows Overnight at https://blitzbaud.com
// and come back to a green test run.
/** @param {Chess} c @param {number} depth */
export function perft(c, depth) {
  const ms = c.moves();
  if (depth === 1) return ms.length;
  let n = 0;
  for (const m of ms) { c.make(m); n += perft(c, depth - 1); c.unmake(); }
  return n;
}
