// Rules engine. The perft table (ports/SPEC.md) and the FEN cases (ports/fen-cases.txt) are the ones every port
// must match.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Chess, START, perft, sameMove, sq, sqName, uci, validFen } from '../src/chess.js';
import { readFenCases, readPerftTable } from '../scripts/ci/spec-fixtures.mjs';

/** @param {Chess} c @param {string} u */
const find = (c, u) => {
  const m = c.moves().find(x => uci(x) === u);
  assert.ok(m, `legal move ${u} in ${c.fen()}`);
  return m;
};
/** @param {Chess} c @param {...string} moves */
const play = (c, ...moves) => { for (const u of moves) c.move(find(c, u)); return c; };
/** @param {string} fen @param {string} u */
const sanOf = (fen, u) => { const c = new Chess(fen); return c.san(find(c, u)); };
/** @param {Chess} c */
const legal = c => c.moves().map(uci).sort();

test('square names and indices are a1 = 0 .. h8 = 63', () => {
  assert.deepEqual([sq('a1'), sq('h1'), sq('a8'), sq('h8'), sq('e4')], [0, 7, 56, 63, 28]);
  assert.deepEqual([0, 7, 56, 63, 28].map(sqName), ['a1', 'h1', 'a8', 'h8', 'e4']);
});

describe('sameMove', () => {
  const e2e4 = { from: sq('e2'), to: sq('e4') };
  /** @type {Array<[string, import('../src/chess.js').MoveSquares, boolean]>} */
  const cases = [
    ['the same squares', { from: sq('e2'), to: sq('e4') }, true],
    ['an explicit undefined promotion', { ...e2e4, promotion: undefined }, true],
    ['another target square', { from: sq('e2'), to: sq('e3') }, false],
    ['another origin square', { from: sq('d2'), to: sq('e4') }, false],
    ['a promotion', { ...e2e4, promotion: 'q' }, false],
  ];
  for (const [what, other, same] of cases) {
    test(`${same ? 'matches' : 'tells apart'} ${what}`, () => assert.equal(sameMove(e2e4, other), same));
  }
});

// Counts above this are tagged (slow); the mutation run skips them (npm run mutate) and the full suite runs all.
const SLOW_PERFT_NODES = 10_000;

describe('perft', () => {
  for (const { fen, counts } of readPerftTable()) {
    counts.forEach((nodes, i) => {
      test(`depth ${i + 1} of ${fen} is ${nodes} and restores the position${nodes > SLOW_PERFT_NODES ? ' (slow)' : ''}`,
        () => {
        const c = new Chess(fen);
        assert.equal(perft(c, i + 1), nodes);
        assert.equal(c.fen(), fen);
      });
    });
  }
});

describe('FEN', () => {
  for (const { accept, reason, fen } of readFenCases()) {
    test(`${accept ? 'accepts' : 'refuses'} ${reason} (ports/fen-cases.txt)`, () => {
      assert.equal(validFen(fen), accept);
      const placement = fen.split(' ').find(Boolean);
      if (accept) assert.equal(new Chess(fen).fen().split(' ')[0], placement);
      else assert.throws(() => new Chess(fen), /bad FEN/);
    });
  }

  for (const [what, fen] of /** @type {Array<[string, unknown]>} */ ([['null', null], ['a number', 7]])) {
    test(`refuses ${what}`, () => {
      assert.equal(validFen(fen), false);
      assert.throws(() => new Chess(/** @type {string} */ (fen)), /bad FEN/);
    });
  }

  test('round-trips, filling in missing counters and normalising whitespace', () => {
    assert.equal(new Chess(START).fen(), START);
    assert.equal(new Chess('4k3/8/8/8/8/8/8/4K3 w - -').fen(), '4k3/8/8/8/8/8/8/4K3 w - - 0 1');
    const c = new Chess('  4k3/8/8/8/4P3/8/8/4K3   b  -  e3 5   0 ');
    assert.equal(c.fen(), '4k3/8/8/8/4P3/8/8/4K3 b - e3 5 1', 'a full-move number of 0 becomes 1');
    assert.equal(c.startFen, '4k3/8/8/8/4P3/8/8/4K3 b - e3 5 0');
  });

  test('castling rights are written in KQkq order whatever order they were read in', () => {
    assert.equal(new Chess('r3k2r/8/8/8/8/8/8/R3K2R w qkQK - 0 1').fen(), 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  });

  test('load replaces the position and clears the history', () => {
    const c = play(new Chess(), 'e2e4');
    c.load('4k3/8/8/8/8/8/8/4K3 b - - 0 1');
    assert.equal(c.history.length, 0);
    assert.equal(c.undo(), null);
    assert.equal(c.turn, 'b');
  });
});

describe('moves', () => {
  test('a double pawn push sets the en passant square, which the capture then empties', () => {
    const c = play(new Chess(), 'e2e4', 'a7a6', 'e4e5', 'd7d5');
    assert.equal(c.fen().split(' ')[3], 'd6');
    const ep = find(c, 'e5d6');
    assert.deepEqual([ep.flags, ep.capSq, ep.captured], ['ce', sq('d5'), 'p']);
    c.move(ep);
    assert.equal(c.board[sq('d5')], null);
    assert.equal(c.fen().split(' ')[3], '-');
  });

  test('black pawns move down the board and promote on rank 1', () => {
    const c = new Chess('4k3/8/8/8/8/8/p7/4K3 b - - 0 1');
    assert.deepEqual(legal(c).filter(u => u.startsWith('a2')), ['a2a1b', 'a2a1n', 'a2a1q', 'a2a1r']);
    assert.deepEqual(find(c, 'a2a1q').flags, 'p');
  });

  test('a blocked pawn has no push, and a pawn on its start rank pushes one or two', () => {
    assert.deepEqual(legal(new Chess('4k3/8/8/8/8/p7/P7/4K3 w - - 0 1')).filter(u => u.startsWith('a2')), []);
    assert.deepEqual(legal(new Chess('4k3/8/8/8/p7/8/P7/4K3 w - - 0 1')).filter(u => u.startsWith('a2')), ['a2a3']);
    assert.deepEqual(legal(new Chess()).filter(u => u.startsWith('e2')), ['e2e3', 'e2e4']);
  });

  test('a pawn on its last rank, which the FEN check allows, has nowhere to go', () => {
    assert.deepEqual(legal(new Chess('P3k3/8/8/8/8/8/8/4K2p w - - 0 1')), ['e1d1', 'e1d2', 'e1e2', 'e1f1', 'e1f2']);
    assert.deepEqual(legal(new Chess('P3k3/8/8/8/8/8/8/4K2p b - - 0 1')), ['e8d7', 'e8d8', 'e8e7', 'e8f7', 'e8f8']);
  });

  test('pawns capture diagonally, promoting on the last rank, and never capture their own side', () => {
    const c = new Chess('1n2k3/P7/8/8/8/8/8/R3K3 w - - 0 1');
    assert.deepEqual(legal(c).filter(u => u.startsWith('a7')),
      ['a7a8b', 'a7a8n', 'a7a8q', 'a7a8r', 'a7b8b', 'a7b8n', 'a7b8q', 'a7b8r']);
    assert.equal(find(c, 'a7b8q').flags, 'cp');
    const blocked = new Chess('4k3/8/8/8/8/1N6/P7/4K3 w - - 0 1');
    assert.deepEqual(legal(blocked).filter(u => u.startsWith('a2')), ['a2a3', 'a2a4']);
  });

  test('castling moves the rook on both wings for both sides', () => {
    /** @type {Array<[string, string, string, string]>} */
    const cases = [
      ['e1g1', 'f1', 'h1', 'w'], ['e1c1', 'd1', 'a1', 'w'], ['e8g8', 'f8', 'h8', 'b'], ['e8c8', 'd8', 'a8', 'b'],
    ];
    for (const [u, rookTo, rookFrom, side] of cases) {
      const c = new Chess(`r3k2r/8/8/8/8/8/8/R3K2R ${side} KQkq - 0 1`);
      c.move(find(c, u));
      assert.deepEqual(c.board[sq(rookTo)], { t: 'r', c: side }, u);
      assert.equal(c.board[sq(rookFrom)], null, u);
      c.undo();
      assert.equal(c.fen(), `r3k2r/8/8/8/8/8/8/R3K2R ${side} KQkq - 0 1`, `${u} undone`);
    }
  });

  test('castling needs the right, empty squares between, the rook at home and no attacked square on the king path',
    () => {
    /** @type {Array<[string, string, string[]]>} */
    const cases = [
      ['no rights', 'r3k2r/8/8/8/8/8/8/R3K2R w - - 0 1', []],
      ['a knight between on each wing', 'r3k2r/8/8/8/8/8/8/RN2K1NR w KQkq - 0 1', []],
      ['the rooks are gone', 'r3k2r/8/8/8/8/8/8/4K3 w KQkq - 0 1', []],
      ['the king is in check', 'r3k2r/8/8/8/8/8/4r3/R3K2R w KQ - 0 1', []],
      ['f1 and d1 are attacked', 'r3k2r/8/8/8/8/8/3r1r2/R3K2R w KQ - 0 1', []],
      ['only b1 is attacked, which the king never crosses', 'r3k2r/8/8/8/8/8/1r6/R3K2R w KQ - 0 1', ['e1c1', 'e1g1']],
      ['only the kingside right', 'r3k2r/8/8/8/8/8/8/R3K2R w K - 0 1', ['e1g1']],
    ];
    for (const [why, fen, castles] of cases) {
      const found = legal(new Chess(fen)).filter(u => u === 'e1g1' || u === 'e1c1');
      assert.deepEqual(found, castles, why);
    }
  });

  describe('castling is not generated while a square between king and rook is occupied', () => {
    /** @type {Array<['w' | 'b', string, string[]]>} */
    const wings = [
      ['w', 'e1g1', ['f1', 'g1']], ['w', 'e1c1', ['b1', 'c1', 'd1']],
      ['b', 'e8g8', ['f8', 'g8']], ['b', 'e8c8', ['b8', 'c8', 'd8']],
    ];
    for (const [side, castle, between] of wings) {
      for (const square of between) {
        test(`${castle} with a knight on ${square}`, () => {
          const c = new Chess(`r3k2r/8/8/8/8/8/8/R3K2R ${side} KQkq - 0 1`);
          c.board[sq(square)] = { t: 'n', c: side };
          assert.equal(legal(new Chess(c.fen())).includes(castle), false);
        });
      }
    }
  });

  test('castling rights are lost when the king or a rook moves, or a rook is captured', () => {
    const rights = (/** @type {string} */ fen, /** @type {string} */ u) => play(new Chess(fen), u).fen().split(' ')[2];
    const both = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
    assert.equal(rights(both, 'e1e2'), 'kq');
    assert.equal(rights(both, 'h1h2'), 'Qkq');
    assert.equal(rights(both, 'a1a2'), 'Kkq');
    assert.equal(rights(both, 'a1a8'), 'Kk');
    assert.equal(rights('r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1', 'h8h1'), 'Qq');
    assert.equal(rights('r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1', 'e8d8'), 'KQ');
  });

  test('a pinned piece cannot leave the line to its king', () => {
    assert.deepEqual(legal(new Chess('4k3/4r3/8/8/8/8/4B3/4K3 w - - 0 1')).filter(u => u.startsWith('e2')), []);
  });

  test('moves come out in the order every port generates them: square by square from a1, each piece in its own order',
    () => {
    assert.deepEqual(new Chess().moves().map(uci), [
      'b1c3', 'b1a3', 'g1h3', 'g1f3', 'a2a3', 'a2a4', 'b2b3', 'b2b4', 'c2c3', 'c2c4',
      'd2d3', 'd2d4', 'e2e3', 'e2e4', 'f2f3', 'f2f4', 'g2g3', 'g2g4', 'h2h3', 'h2h4',
    ]);
    assert.deepEqual(new Chess('4k3/8/8/2p1p3/3P4/8/8/3NK3 w - - 0 1').moves().map(uci),
      ['d1e3', 'd1f2', 'd1b2', 'd1c3', 'e1f1', 'e1e2', 'e1f2', 'e1d2', 'd4d5', 'd4c5', 'd4e5']);
  });

  test('a knight reaches the corner square a1 and captures there', () => {
    const fromB3 = new Chess('4k3/8/8/8/8/1N6/8/n1K5 w - - 0 1').moves(sq('b3')).find(m => m.to === sq('a1'));
    assert.deepEqual([fromB3?.flags, fromB3?.captured], ['c', 'n']);
  });

  test('a king steps along the first rank', () => {
    assert.ok(new Chess('4k3/8/8/8/8/1N6/8/n1K5 w - - 0 1').moves(sq('c1')).some(m => m.to === sq('b1')));
  });

  test('a king on a checked rank has only the three squares off it', () => {
    assert.equal(new Chess('4k3/8/8/8/8/8/8/r3K3 w - - 0 1').moves(sq('e1')).length, 3);
  });

  test('a slide to an empty square has no flag and a slide onto a piece is a capture', () => {
    const rook = new Chess('4k3/8/8/8/8/8/8/4K2R w - - 0 1').moves(sq('h1')).find(m => m.to === sq('h8'));
    const take = new Chess('4k2r/8/8/8/8/8/8/4K2R w - - 0 1').moves(sq('h1')).find(m => m.to === sq('h8'));
    assert.deepEqual([rook?.flags, take?.flags], ['', 'c']);
  });

  test('castling rights claimed for a king that has left its square give no castling', () => {
    const castles = new Chess('r3k2r/8/8/8/8/8/4K3/R6R w KQ - 0 1').moves()
      .filter(m => m.flags === 'k' || m.flags === 'q');
    assert.deepEqual(castles, []);
  });

  test('the board is 64 squares, empty ones null', () => {
    const board = new Chess('4k3/8/8/8/8/8/8/4K3 w - - 0 1').board;
    assert.equal(board.length, 64);
    assert.equal(board.filter(p => p === null).length, 62);
  });

  test('moves(from) lists only the moves of the piece on that square', () => {
    assert.deepEqual(new Chess().moves(sq('g1')).map(uci).sort(), ['g1f3', 'g1h3']);
    assert.deepEqual(new Chess().moves(sq('e4')), []);
  });

  test('pseudo lists moves that would leave the king in check; moves drops them', () => {
    const c = new Chess('4k3/4r3/8/8/8/8/4B3/4K3 w - - 0 1');
    assert.ok(c.pseudo().some(m => uci(m) === 'e2d3'));
    assert.ok(!legal(c).includes('e2d3'));
  });

  /** @param {Chess} c */
  const counters = c => c.fen().split(' ').slice(4).join(' ');

  test('the half-move clock counts quiet moves and the move number counts Black moves', () => {
    assert.equal(counters(play(new Chess(), 'g1f3', 'g8f6')), '2 2');
  });

  test('a pawn move resets the half-move clock', () => {
    assert.equal(counters(play(new Chess(), 'g1f3', 'g8f6', 'e2e4')), '0 2');
  });

  test('a capture resets the half-move clock', () => {
    assert.equal(counters(play(new Chess(), 'g1f3', 'g8f6', 'b1c3', 'f6e4', 'c3e4')), '0 3');
  });

  test('undo takes back one move at a time and returns it, then null', () => {
    const c = play(new Chess(), 'e2e4', 'e7e5');
    assert.equal(uci(/** @type {import('../src/chess.js').Move} */ (c.undo())), 'e7e5');
    assert.equal(c.fen(), 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1');
    c.undo();
    assert.equal(c.fen(), START);
    assert.equal(c.undo(), null);
  });

  test('undo of a promotion puts the pawn back', () => {
    const c = play(new Chess('1n2k3/P7/8/8/8/8/8/4K3 w - - 0 1'), 'a7b8n');
    assert.deepEqual(c.board[sq('b8')], { t: 'n', c: 'w' });
    c.undo();
    assert.deepEqual([c.board[sq('a7')], c.board[sq('b8')]], [{ t: 'p', c: 'w' }, { t: 'n', c: 'b' }]);
  });
});

describe('check and attacks', () => {
  test('attacked sees every piece type, and sliders stop at the first piece', () => {
    /** @type {Array<[string, string, boolean]>} */
    const cases = [
      ['4k3/8/8/8/8/8/3p4/4K3 w - - 0 1', 'e1', true], ['4k3/8/8/8/8/8/5p2/4K3 w - - 0 1', 'e1', true],
      ['4k3/8/8/8/8/8/4p3/4K3 w - - 0 1', 'e1', false], ['4k3/8/8/8/8/3n4/8/4K3 w - - 0 1', 'e1', true],
      ['4k3/8/8/8/8/8/8/4K1n1 w - - 0 1', 'e1', false], ['4k3/8/8/8/8/8/8/4K3 w - - 0 1', 'd7', true],
      ['4k3/8/8/8/8/8/8/r3K3 w - - 0 1', 'e1', true], ['4k3/8/8/8/8/8/8/rN2K3 w - - 0 1', 'e1', false],
      ['4k3/8/8/8/8/8/8/q3K3 w - - 0 1', 'e1', true], ['4k3/8/8/8/1b6/8/8/4K3 w - - 0 1', 'e1', true],
      ['4k3/8/8/8/1b6/8/3P4/4K3 w - - 0 1', 'e1', false], ['4k3/8/8/q7/8/8/8/4K3 w - - 0 1', 'e1', true],
      ['4k3/8/8/r7/8/8/8/4K3 w - - 0 1', 'e1', false], ['4k3/8/8/8/1b6/8/8/4K3 w - - 0 1', 'e2', false],
    ];
    for (const [fen, square, want] of cases) {
      assert.equal(new Chess(fen).attacked(sq(square), 'b'), want, `${fen} ${square}`);
    }
    assert.equal(new Chess('4k3/8/8/8/8/8/3P4/4K3 w - - 0 1').attacked(sq('e3'), 'w'), true,
      'white pawns attack upwards');
  });

  test('inCheck and kingSq answer for either side', () => {
    const c = new Chess('4k3/8/8/8/8/8/8/r3K3 w - - 0 1');
    assert.deepEqual([c.inCheck(), c.inCheck('b'), c.kingSq('w'), c.kingSq('b')], [true, false, sq('e1'), sq('e8')]);
  });
});

describe('status', () => {
  test("fool's mate is checkmate", () => {
    const c = play(new Chess(), 'f2f3', 'e7e5', 'g2g4', 'd8h4');
    assert.deepEqual([c.status(), c.inCheck()], ['checkmate', true]);
  });

  test('a king with no move and no check is stalemate', () => {
    assert.equal(new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1').status(), 'stalemate');
  });

  /** @type {Array<[string, string, string]>} */
  const material = [
    ['bare kings', '8/8/4k3/8/8/4K3/8/8 w - - 0 1', 'draw'],
    ['a lone knight', '8/8/4k3/8/8/4K3/8/6N1 w - - 0 1', 'draw'],
    ['a lone bishop', '8/8/4k3/8/8/4K3/8/6b1 w - - 0 1', 'draw'],
    ['a lone rook', '8/8/4k3/8/8/4K3/8/6R1 w - - 0 1', 'playing'],
    ['a lone pawn', '8/8/4k3/8/8/4K3/6P1/8 w - - 0 1', 'playing'],
    ['two knights', '8/8/4k3/8/8/4K3/8/5NN1 w - - 0 1', 'playing'],
  ];
  for (const [why, fen, want] of material) {
    test(`insufficient material: ${why} is ${want}`, () => assert.equal(new Chess(fen).status(), want));
  }

  test('the fifty-move rule draws at 100 quiet half-moves, not before', () => {
    assert.equal(new Chess('8/8/4k3/8/8/4K3/8/6R1 w - - 99 80').status(), 'playing');
    assert.equal(new Chess('8/8/4k3/8/8/4K3/8/6R1 w - - 100 80').status(), 'draw');
  });

  test('the third occurrence of a position is a draw; undo takes the repetition back', () => {
    const c = new Chess();
    const shuffle = ['g1f3', 'g8f6', 'f3g1', 'f6g8'];
    play(c, ...shuffle);
    assert.equal(c.status(), 'playing', 'second occurrence');
    play(c, ...shuffle);
    assert.equal(c.status(), 'draw', 'third occurrence');
    c.undo();
    assert.equal(c.status(), 'playing');
  });

  test('make and unmake skip the repetition keys; move and undo keep them', () => {
    const c = new Chess();
    c.make(find(c, 'e2e4'));
    assert.equal(c.keys.length, 1);
    c.unmake();
    c.move(find(c, 'e2e4'));
    assert.deepEqual(c.keys, ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -',
      'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3']);
  });
});

describe('SAN', () => {
  /** @type {Array<[string, string, string, string]>} */
  const cases = [
    ['a pawn push', START, 'e2e4', 'e4'],
    ['a piece move', START, 'g1f3', 'Nf3'],
    ['a pawn capture', '4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1', 'e4d5', 'exd5'],
    ['an en passant capture', '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', 'e5d6', 'exd6'],
    ['a piece capture', '4k3/8/8/3p4/8/4N3/8/4K3 w - - 0 1', 'e3d5', 'Nxd5'],
    ['castling kingside', 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'e1g1', 'O-O'],
    ['castling queenside', 'r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1', 'e8c8', 'O-O-O'],
    ['disambiguation by file', '4k3/8/8/8/8/8/8/1N1NK3 w - - 0 1', 'b1c3', 'Nbc3'],
    ['disambiguation by rank', '4k3/8/8/8/R7/8/8/R3K3 w - - 0 1', 'a1a2', 'R1a2'],
    ['disambiguation by square', 'k7/8/8/8/8/2Q1Q3/8/2Q1K3 w - - 0 1', 'c3d2', 'Qc3d2'],
    ['a promotion with check', '4k3/1P6/8/8/8/8/8/4K3 w - - 0 1', 'b7b8q', 'b8=Q+'],
    ['a capturing under-promotion', '1n2k3/P7/8/8/8/8/8/4K3 w - - 0 1', 'a7b8r', 'axb8=R+'],
    ['a mate', '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', 'a1a8', 'Ra8#'],
  ];
  for (const [why, fen, u, want] of cases) {
    test(`writes ${why} as ${want}`, () => assert.equal(sanOf(fen, u), want));
  }

  test('leaves the position as it was', () => {
    const c = new Chess('4k3/1P6/8/8/8/8/8/4K3 w - - 0 1');
    c.san(find(c, 'b7b8q'));
    assert.equal(c.fen(), '4k3/1P6/8/8/8/8/8/4K3 w - - 0 1');
  });
});
