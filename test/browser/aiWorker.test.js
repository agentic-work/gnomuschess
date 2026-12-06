// The engine worker's message protocol: requests carry an id, replies echo it with plain-square results.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const posted = [];
globalThis.self = { postMessage: message => posted.push(message) };
const { reply } = await import('../../src/aiWorker.js');

const BACK_RANK_MATE = '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1';

test('a move request is answered with the best move as plain squares, under the same id', () => {
  assert.deepEqual(reply({ id: 7, type: 'move', fen: BACK_RANK_MATE, depth: 2 }),
    { id: 7, result: { from: 0, to: 56, promotion: undefined } });
});

test('a promotion keeps its piece letter', () => {
  const { result } = reply({ id: 1, type: 'move', fen: '7k/P7/8/8/8/8/8/K7 w - - 0 1', depth: 1 });
  assert.deepEqual(result, { from: 48, to: 56, promotion: 'q' });
});

test('with no legal move the result is null', () => {
  assert.deepEqual(reply({ id: 2, type: 'move', fen: '6Rk/6RR/8/8/8/8/8/K7 b - - 0 1', depth: 2 }),
    { id: 2, result: null });
});

test('an analyse request returns the n best lines with SAN and scores, best first', () => {
  const { id, result } = reply({ id: 3, type: 'analyse', fen: BACK_RANK_MATE, depth: 2, n: 2 });
  assert.equal(id, 3);
  assert.equal(result.length, 2);
  assert.deepEqual(Object.keys(result[0]), ['from', 'to', 'promotion', 'san', 'score', 'mate']);
  assert.equal(result[0].san, 'Ra8#');
  assert.ok(result[0].score > result[1].score, `scores ${result[0].score} then ${result[1].score}`);
});

test('the worker posts each reply for the message it received', () => {
  self.onmessage({ data: { id: 9, type: 'move', fen: BACK_RANK_MATE, depth: 1 } });
  assert.deepEqual(posted.at(-1), { id: 9, result: { from: 0, to: 56, promotion: undefined } });
});

test('a bad FEN throws, which the page sees as the worker\'s error event', () => {
  assert.throws(() => reply({ id: 4, type: 'move', fen: 'not a fen', depth: 1 }));
});
