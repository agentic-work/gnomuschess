// Engine invariants over random games. Seeded, so a failure replays bit for bit: fast-check prints the seed
// and the shrunk move-index list, and `{ seed, path }` from that report reproduces it. All are tagged (slow):
// the mutation run skips them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { Chess, START, uci, validFen } from '../src/chess.js';
import { parseAgentMove } from '../server/agents.js';

const SEED = 20261130;
const RUNS = 200;
const settings = { seed: SEED, numRuns: RUNS };
const OPENINGS = [START, 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
  '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1'];

// A game: a start position and a list of choices, each picking a legal move by index (mod the move count),
// so every generated game is legal and shrinks toward shorter, simpler ones.
const game = fc.record({ start: fc.constantFrom(...OPENINGS), picks: fc.array(fc.nat(), { maxLength: 60 }) });

/** @param {{ start: string, picks: number[] }} g @param {(c: Chess) => void} [visit] called before each move */
function playOut({ start, picks }, visit = () => {}) {
  const c = new Chess(start);
  for (const pick of picks) {
    const moves = c.moves();
    if (!moves.length) break;
    visit(c);
    c.move(/** @type {import('../src/chess.js').Move} */ (moves[pick % moves.length]));
  }
  return c;
}

/** @param {Chess} c */
const snapshot = c => JSON.stringify([c.board, c.turn, c.castling, c.ep, c.half, c.full]);

test('every reachable position writes a FEN that reads back to the same position (slow)', () => {
  fc.assert(fc.property(game, g => {
    const c = playOut(g);
    const fen = c.fen();
    assert.equal(validFen(fen), true, fen);
    assert.equal(new Chess(fen).fen(), fen);
  }), settings);
});

test('make then unmake of any legal move restores the position exactly (slow)', () => {
  fc.assert(fc.property(game, g => {
    playOut(g, c => {
      const before = snapshot(c);
      for (const m of c.moves()) {
        c.make(m);
        c.unmake();
        assert.equal(snapshot(c), before, uci(m));
      }
    });
  }), settings);
});

test('no legal move leaves the mover in check, and every pseudo-move that does is filtered out (slow)', () => {
  fc.assert(fc.property(game, g => {
    const c = playOut(g);
    const us = c.turn, legal = new Set(c.moves().map(uci));
    for (const m of c.pseudo()) {
      c.make(m);
      const exposed = c.inCheck(us);
      c.unmake();
      assert.equal(legal.has(uci(m)), !exposed, uci(m));
    }
  }), settings);
});

test('SAN names each legal move uniquely and reads back to that same move (slow)', () => {
  fc.assert(fc.property(game, g => {
    const c = playOut(g);
    const moves = c.moves(), sans = moves.map(m => c.san(m));
    assert.equal(new Set(sans).size, sans.length, sans.join(' '));
    moves.forEach((m, i) => {
      const read = parseAgentMove(`MOVE: ${sans[i]}`, c);
      assert.equal(read && uci(read), uci(m), sans[i]);
    });
  }), settings);
});

test('mirroring the position (flip ranks, swap colours) keeps the number of legal moves (slow)', () => {
  /** @param {string} fen */
  const mirror = fen => {
    const [placement = '', side, castling = '', ep = ''] = fen.split(' ');
    /** @param {string} s */
    const swap = s => [...s].map(ch => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase())).join('');
    const mirroredEp = ep === '-' ? '-' : ep[0] + (9 - Number(ep[1]));
    return [swap(placement.split('/').reverse().join('/')), side === 'w' ? 'b' : 'w',
      castling === '-' ? '-' : [...swap(castling)].sort().join(''), mirroredEp, '0 1'].join(' ');
  };
  fc.assert(fc.property(game, g => {
    const c = playOut(g);
    assert.equal(new Chess(mirror(c.fen())).moves().length, c.moves().length, c.fen());
  }), settings);
});
