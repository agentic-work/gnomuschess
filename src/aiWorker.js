// Web Worker running the engine off the main thread. Moves cross the boundary as plain
// {from, to, promotion} squares; main.js re-matches them against its own legal moves.
// An exception (for example a bad FEN) surfaces as the worker's error event, which fails every pending request.
import { Chess } from './chess.js';
import { bestMove, analyse } from './ai.js';

/** @typedef {import('./chess.js').Move} Move */
/** @typedef {{ id: number, type: string, fen: string, depth: number, n?: number }} EngineRequest */

/** @param {Move} m */
const squares = m => ({ from: m.from, to: m.to, promotion: m.promotion });

/**
 * type 'analyse': the n best lines at depth, with SAN and scores. Any other type: the move to play, or null.
 * @param {EngineRequest} request
 */
export function reply({ id, type, fen, depth, n }) {
  const c = new Chess(fen);
  if (type === 'analyse') {
    const lines = analyse(c, depth, n).map(({ move, san, score, mate }) => ({ ...squares(move), san, score, mate }));
    return { id, result: lines };
  }
  const m = bestMove(c, depth);
  return { id, result: m && squares(m) };
}

self.onmessage = (/** @type {MessageEvent<EngineRequest>} */ { data }) => self.postMessage(reply(data));
