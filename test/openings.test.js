// The opening book: the longest listed line the game so far begins with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openingFor } from '../src/openings.js';

/** @type {Array<[string[], string | null]>} */
const CASES = [
  [[], null],
  [['a3'], null],
  [['e4'], "King's Pawn Opening"],
  [['e4', 'c5'], 'Sicilian Defence'],
  [['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6'], 'Ruy Lopez'],
  [['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'b4'], 'Evans Gambit'],
  [['d4', 'd5', 'c4'], "Queen's Gambit"],
  [['d4', 'Nf6', 'Bf4'], 'London System'],
  [['e4', 'e5', 'f4+'], "King's Gambit"],
  [['e4', 'e5', 'Nf3', 'd6'], 'Philidor Defence'],
];
for (const [history, name] of CASES) {
  test(`${history.join(' ') || 'no moves'} is ${name ?? 'not in the book'}`, () => {
    assert.equal(openingFor(history)?.name ?? null, name);
  });
}

test('an opening reached by two move orders gets the same name and note by either', () => {
  const viaD5 = openingFor(['d4', 'd5', 'Bf4']);
  const viaNf6 = openingFor(['d4', 'Nf6', 'Bf4']);

  assert.equal(viaD5?.name, 'London System');
  assert.equal(viaNf6?.name, 'London System');
  assert.equal(viaD5?.note, viaNf6?.note);
});

test('the book has exactly one joke entry, and it admits it', () => {
  const g = openingFor(['a4', 'a5', 'h4', 'h5']);
  assert.equal(g?.name, 'Gnomus Gambit');
  assert.match(g?.note ?? '', /not theory/);
  assert.equal(openingFor(['a4']), null);
});
