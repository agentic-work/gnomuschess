// The two tables every engine is tested against, read from the files that hold them: the perft table in
// ports/SPEC.md and the strict FEN cases in ports/fen-cases.txt. Also the output lines SPEC.md pins word for word.
// The JavaScript tests and the conformance gate both use these, so the expected answers live in one place.
import { readFileSync } from 'node:fs';

const PORTS_DIR = new URL('../../ports/', import.meta.url);
const PERFT_ROW = /^\| `(?<fen>[^`]+)` \| (?<counts>\d+:\d+(?: \d+:\d+)*) \|$/;
const CASE_FIELDS = 3;

/** @typedef {{ fen: string, counts: number[] }} PerftRow counts[i] is the node count at depth i + 1 */
/** @typedef {{ accept: boolean, reason: string, fen: string }} FenCase */

/** @param {string} text @returns {string[]} */
const lines = text => text.replace(/\r\n/g, '\n').split('\n');

/**
 * Rows of the perft table in a SPEC.md text. Depths must run 1, 2, 3... so a row cannot skip one silently.
 * @param {string} spec
 * @returns {PerftRow[]}
 */
export function parsePerftTable(spec) {
  /** @type {PerftRow[]} */
  const rows = [];
  for (const line of lines(spec)) {
    const groups = PERFT_ROW.exec(line)?.groups;
    if (!groups) continue;
    const pairs = groups.counts.trim().split(' ').map(pair => pair.split(':').map(Number));
    if (pairs.some(([depth], i) => depth !== i + 1)) throw new Error(`perft row depths must run 1, 2, 3...: ${line}`);
    rows.push({ fen: groups.fen, counts: pairs.map(([, nodes]) => nodes) });
  }
  if (!rows.length) throw new Error('no perft table found');
  return rows;
}

// A FEN writes a character the file must not hold as itself (a tab, a no-break space, a space at the end of a line)
// as \u{hex}.
const FEN_ESCAPE = /\\u\{([0-9A-Fa-f]{1,6})\}/g;

/** @param {string} fen */
const unescapeFen = fen => fen.replace(FEN_ESCAPE, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));

/**
 * Cases of a fen-cases.txt text: `verdict | reason | FEN` per line, `#` comments and blank lines skipped.
 * @param {string} text
 * @returns {FenCase[]}
 */
export function parseFenCases(text) {
  /** @type {FenCase[]} */
  const cases = [];
  for (const line of lines(text)) {
    if (!line.trim() || line.startsWith('#')) continue;
    const fields = line.split(' | ');
    if (fields.length !== CASE_FIELDS || (fields[0] !== 'accept' && fields[0] !== 'refuse')) {
      throw new Error(`not a FEN case: ${line}`);
    }
    const [verdict, reason, fen] = fields;
    cases.push({ accept: verdict === 'accept', reason, fen: unescapeFen(fen) });
  }
  return cases;
}

/** @returns {PerftRow[]} */
export const readPerftTable = () => parsePerftTable(readFileSync(new URL('SPEC.md', PORTS_DIR), 'utf8'));

/** @returns {FenCase[]} */
export const readFenCases = () => parseFenCases(readFileSync(new URL('fen-cases.txt', PORTS_DIR), 'utf8'));

/**
 * The output lines ports/SPEC.md pins word for word. about ends with a line feed; the others are single lines.
 * @typedef {{ about: string, noAgent: string, bannerEnd: string, badFen: string,
 *   gameOver: { whiteMates: string, blackMates: string, stalemate: string, draw: string } }} PinnedLines
 */

const ABOUT_BLOCK = /`about` \(in game\) and `--about` print exactly:\n\n```\n([^`]+)```/;
const NO_AGENT_LINE = /When no agent is installed[^\n]*\n`([^`]+)`/;
const BANNER_END = /The game start banner ends with `([^`]+)`/;
const BAD_FEN_LINE = /A FEN that fails the check below prints the line `([^`]+)`/;
const GAME_OVER_SENTENCE = /When the game is over, ([^]*?)insufficient material\./;
const QUOTED = /`([^`]+)`/g;

/** @param {RegExp} pattern @param {string} text @param {string} what @returns {string} */
function pinned(pattern, text, what) {
  const found = pattern.exec(text)?.[1];
  if (found === undefined) throw new Error(`no ${what} found`);
  return found;
}

/**
 * The pinned lines of a SPEC.md text. The game-over sentence quotes `Checkmate. White wins.` and then only the
 * `Black wins.` that replaces its ending.
 * @param {string} spec
 * @returns {PinnedLines}
 */
export function parsePinnedLines(spec) {
  const text = lines(spec).join('\n');
  const sentence = pinned(GAME_OVER_SENTENCE, text, 'game-over sentence');
  const [whiteMates, blackWins, stalemate, draw] = [...sentence.matchAll(QUOTED)].map(([, quoted]) => quoted);
  if (draw === undefined) throw new Error(`the game-over sentence quotes fewer than four lines: ${sentence}`);
  return {
    about: pinned(ABOUT_BLOCK, text, 'about text'),
    noAgent: pinned(NO_AGENT_LINE, text, 'no-agent line'),
    bannerEnd: pinned(BANNER_END, text, 'banner ending'),
    badFen: pinned(BAD_FEN_LINE, text, 'bad-FEN line'),
    gameOver: { whiteMates, blackMates: whiteMates.replace('White wins.', blackWins), stalemate, draw },
  };
}

/** @returns {PinnedLines} */
export const readPinnedLines = () => parsePinnedLines(readFileSync(new URL('SPEC.md', PORTS_DIR), 'utf8'));
