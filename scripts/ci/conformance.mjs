// @ts-check
// Conformance gate (ports/SPEC.md): every port prints the perft counts of the SPEC table, gives every case in
// ports/fen-cases.txt its verdict, refuses the same command lines the same way and prints the lines SPEC.md pins.
// The expected answers are the literals in those two files, and the reference engine (src/chess.js) is held to
// them too, so a bug the reference shares with a port still fails, and so does wording all ports drift to alike.
// Beyond one-shot command lines, every port plays the same scripted games, some to each pinned ending, meets the
// same fake agent (fake-agent.mjs), starts with no agent installed and loses its stdout the same way.
// Run after the ports are built (aisdlc.yml), on each OS: argument decoding and process trees differ between them.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Chess, perft, validFen } from '../../src/chess.js';
import { readFenCases, readPerftTable, readPinnedLines } from './spec-fixtures.mjs';

/** @typedef {import('./spec-fixtures.mjs').PerftRow} PerftRow */
/** @typedef {import('./spec-fixtures.mjs').FenCase} FenCase */
/** @typedef {{ status: number | null, stdout: string, stderr: string, elapsedMs: number }} RunResult */
/** @typedef {{ label: string, args: string[], passes: (r: RunResult) => boolean }} Check */

export const USAGE_EXIT = 2;
export const PINNED = readPinnedLines();
const STALEMATE = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1';
const BACK_RANK_MATE = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
// Each is refused with USAGE_EXIT and nothing on stdout, before a game could start.
export const USAGE_ERRORS = [
  ['--depth', '9'], ['--color', 'x'], ['--perft'], ['--perft', '0'], ['--perft', '100'], ['--perft', '+2'],
  ['--perft', '1.5'], ['--perft', '99999999999999999999'], ['--perft=2'], ['--bestmove', '2'],
  ['--bestmove', '2', '  '], ['--color', 'x', '--about'], ['--color', 'W', '--perft', '1'], ['--depth', '9', '--about'],
  ['--bogus', '--about'], ['--perft', '\uff12'],
];
// Each prints the usage and exits 0; reading stops at the help command, so an unknown option after it is never read.
const HELP_REQUESTS = [['-h'], ['--help'], ['--help', '--bogus']];
// Each prints exactly this line and exits 0.
/** @type {Array<[string, string[], string]>} */
export const ANSWERS = [
  ['an empty FEN is the start position', ['--perft', '1', ''], '20'],
  ['a FEN of spaces is the start position', ['--perft', '1', '  '], '20'],
  ['a DEPTH with a leading zero', ['--perft', '02'], '400'],
  ['a DEPTH with more leading zeros than any number has digits', ['--perft', '00000000000000000000000000002'], '400'],
  ['the largest DEPTH', ['--perft', '99', STALEMATE], '0'],
  ['--bestmove with a FEN split across arguments', ['--bestmove', '1', ...BACK_RANK_MATE.split(' ')], 'a1a8'],
  ['--bestmove with no legal move', ['--bestmove', '1', STALEMATE], '(none)'],
];

/** @param {string} expected @returns {Check['passes']} */
const prints = expected => r => r.status === 0 && r.stdout === `${expected}\n`;
/** @type {Check['passes']} */
const refusesFen = r => r.status === USAGE_EXIT && r.stdout === '' && r.stderr === `${PINNED.badFen}\n`;
/** @type {Check['passes']} */
const printsUsage = r => r.status === 0 && r.stdout.startsWith('usage: gnomuschess') && r.stderr === '';
/** @type {Check['passes']} */
const isUsageError = r => r.status === USAGE_EXIT && r.stdout === '';

/**
 * Where the reference engine disagrees with the shared tables; empty when it agrees.
 * @param {PerftRow[]} rows @param {FenCase[]} cases
 * @returns {string[]}
 */
export function referenceProblems(rows, cases) {
  /** @type {string[]} */
  const problems = [];
  for (const { fen, counts } of rows) {
    counts.forEach((nodes, i) => {
      const counted = perft(new Chess(fen), i + 1);
      if (counted !== nodes) problems.push(`reference: perft ${i + 1} of ${fen} is ${counted}, SPEC says ${nodes}`);
    });
  }
  for (const { accept, reason, fen } of cases) {
    if (validFen(fen) !== accept) problems.push(`reference: ${accept ? 'refuses' : 'accepts'} ${reason}: ${fen}`);
  }
  return problems;
}

/**
 * Every command line a port is run with, and what it must answer. Perft runs each SPEC row at its deepest depth;
 * an accepted FEN must give the reference's perft 1, so a port that loads it differently fails as well.
 * @param {PerftRow[]} rows @param {FenCase[]} cases
 * @returns {Check[]}
 */
export function portChecks(rows, cases) {
  const accepted = cases.filter(c => c.accept);
  /** @type {Array<{ label: string, words: string[] }>} */
  const badFens = [
    ...cases.filter(c => !c.accept).map(c => ({ label: `bad FEN, ${c.reason}`, words: c.fen.split(' ') })),
    { label: 'bad FEN, an argument after the FEN', words: [...BACK_RANK_MATE.split(' '), 'extra'] },
    { label: 'bad FEN, an option after DEPTH', words: ['--about'] },
    { label: 'bad FEN, an em space, which is no U+0020', words: ['\u2003'] },
  ];
  return [
    ...rows.map(({ fen, counts }) => ({
      label: `perft ${counts.length} of ${fen}`, args: ['--perft', String(counts.length), ...fen.split(' ')],
      passes: prints(String(counts[counts.length - 1])),
    })),
    ...accepted.map(({ reason, fen }) => ({
      label: `accepts ${reason}`, args: ['--perft', '1', fen], passes: prints(String(perft(new Chess(fen), 1))),
    })),
    ...['--perft', '--bestmove'].flatMap(command => badFens.map(({ label, words }) => ({
      label: `${command} ${label}`, args: [command, '1', ...words], passes: refusesFen,
    }))),
    ...USAGE_ERRORS.map(args => ({ label: `usage error for ${JSON.stringify(args)}`, args, passes: isUsageError })),
    ...ANSWERS.map(([label, args, line]) => ({ label, args, passes: prints(line) })),
    ...HELP_REQUESTS.map(args => ({
      label: `${args.join(' ')} prints the usage to stdout`, args, passes: printsUsage,
    })),
    { label: '--about prints the pinned text', args: ['--about'],
      passes: r => r.status === 0 && r.stdout === PINNED.about },
  ];
}

// ---------- Scripted games and agents ----------

/**
 * A game played from a fixed stdin; `passes` judges its output against the lines ports/SPEC.md pins.
 * @typedef {{ label: string, args: string[], input: string | Buffer, passes: (r: RunResult) => boolean }} GameCheck
 */
/**
 * What HOME or USERPROFILE holds: a folder with Claude Code's auth marker, an empty folder, a relative path to the
 * signed-in folder (which must not count), or nothing at all.
 * @typedef {'signed-in' | 'empty' | 'relative' | 'unset'} HomeSetting
 */
/**
 * A run with the fake agent (fake-agent.mjs) installed as `claude`, behaving as `behaviour`. `homes` sets HOME and
 * USERPROFILE (both an empty folder when left out). `survivor` marks the run whose agent leaves a child behind.
 * `replies` are the moves the scripted behaviour answers with, one per agent turn.
 * @typedef {GameCheck & { behaviour: string, homes?: { home: HomeSetting, userProfile: HomeSetting },
 *   survivor?: boolean, replies?: string[] }} AgentCheck
 */

const ENGINE_GAME = ['--opponent', 'engine', '--depth', '1'];
const AS_BLACK = [...ENGINE_GAME, '--color', 'b'];
const ENGINE_MOVE = /^Gnomus engine plays \S+$/gm;
// The human cannot be asked for a colour: none of the ports' colour questions may appear.
const COLOUR_QUESTION = /White or Black|\(w\)hite/;
// ports/SPEC.md pins the reply to a line that is no move, and the help line.
/** @param {string} line */
export const notAMove = line => `Not a legal move: ${line}. Type 'moves' to list them.\n`;
const NOT_A_MOVE = 'Not a legal move: ';
export const HELP_LINE =
  'Moves: SAN (e4, Nf3, O-O, e8=Q) or UCI (e2e4, e7e8q). Commands: moves, undo, about, help, quit.\n';
// No banner or help text names Na3: only the move list shows it.
const LISTED_MOVE = 'Na3';
// Longer than any line buffer a port might cap a line at (Go's bufio.Scanner stops at 64 KiB).
const LONG_LINE = 100_000;
const TOP_RANK = 'r n b q k b n r';
const BOTTOM_RANK = 'R N B Q K B N R';

/** @param {string} text @param {RegExp} pattern */
const count = (text, pattern) => text.match(pattern)?.length ?? 0;
/** @param {RunResult} r */
const whiteAtTheBottom = r => {
  const top = r.stdout.indexOf(TOP_RANK), bottom = r.stdout.indexOf(BOTTOM_RANK);
  return top >= 0 && bottom > top;
};
/** @param {RunResult} r the human's move was played, and the engine answered it */
const playsTheMove = r => !r.stdout.includes(NOT_A_MOVE) && count(r.stdout, ENGINE_MOVE) === 1;
/** @param {string} line @returns {(r: RunResult) => boolean} the line got the pinned reply, and no move was played */
const refuses = line => r => r.stdout.includes(notAMove(line)) && count(r.stdout, ENGINE_MOVE) === 0;

/** @type {GameCheck[]} */
export const GAME_CHECKS = [
  { label: 'the board has White at the bottom when the human plays Black', args: AS_BLACK, input: 'quit\n',
    passes: whiteAtTheBottom },
  { label: 'engine moves are announced, not announced in advance', args: AS_BLACK, input: 'quit\n',
    passes: r => count(r.stdout, ENGINE_MOVE) === 1 && !r.stdout.includes('is thinking') },
  { label: 'undo right after the engine opened takes that move back and the engine moves again', args: AS_BLACK,
    input: 'undo\nquit\n', passes: r => count(r.stdout, ENGINE_MOVE) === 2 },
  { label: 'exit leaves the game', args: ENGINE_GAME, input: 'exit\nmoves\n',
    passes: r => r.status === 0 && !r.stdout.includes(LISTED_MOVE) },
  { label: 'q alone is not a quit word', args: ENGINE_GAME, input: 'q\nmoves\nquit\n',
    passes: r => r.stdout.includes(LISTED_MOVE) },
  { label: 'an empty line does nothing', args: ENGINE_GAME, input: '\nquit\n',
    passes: r => r.status === 0 && !r.stdout.includes(NOT_A_MOVE) },
  { label: 'a colour alone asks only for the opponent, and an empty answer is the engine',
    args: ['--color', 'b', '--depth', '1'], input: '\nquit\n',
    passes: r => /ou (are|play) Black against Gnomus engine/.test(r.stdout) && !COLOUR_QUESTION.test(r.stdout) },
  { label: 'an empty --opponent is refused before the game', args: ['--opponent', ''], input: '\nquit\n',
    passes: r => r.status === USAGE_EXIT && !r.stdout.includes('against') },
  { label: 'a byte that is not UTF-8 is read as U+FFFD and the game goes on', args: ENGINE_GAME,
    input: Buffer.from('\x81\nmoves\nquit\n', 'latin1'),
    passes: r => r.status === 0 && r.stdout.includes(notAMove('\ufffd')) && r.stdout.includes(LISTED_MOVE) },
  { label: 'a line far longer than any move is no move and the game goes on', args: ENGINE_GAME,
    input: `${'x'.repeat(LONG_LINE)}\nmoves\nquit\n`,
    passes: r => r.status === 0 && r.stdout.includes(notAMove('x'.repeat(LONG_LINE)))
      && r.stdout.includes(LISTED_MOVE) },
  { label: 'text beyond Latin-1 is read and echoed as UTF-8', args: ENGINE_GAME, input: '\u00e9\u4e2d\nquit\n',
    passes: r => r.stdout.includes(notAMove('\u00e9\u4e2d')) },
  { label: 'only spaces and tabs are trimmed: a no-break space stays', args: ENGINE_GAME, input: '\u00a0e4\nquit\n',
    passes: refuses('\u00a0e4') },
  { label: 'the whole line names the move: a word after it is no move', args: ENGINE_GAME, input: 'e4 please\nquit\n',
    passes: refuses('e4 please') },
  { label: 'spaces, tabs and the carriage return of a CRLF are trimmed', args: ENGINE_GAME, input: ' \te4\t\r\nquit\n',
    passes: playsTheMove },
  { label: 'only one carriage return before the line feed is dropped: e4 CR CR LF is no move', args: ENGINE_GAME,
    input: 'e4\r\r\nquit\n', passes: r => r.status === 0 && r.stdout.includes(NOT_A_MOVE) },
  { label: 'a Ctrl-Z byte is ordinary input, not the end of the game', args: ENGINE_GAME,
    input: '\x1a\nquit\n', passes: r => r.status === 0 && r.stdout.includes(NOT_A_MOVE) },
  { label: 'a move is matched as an agent move is: the markdown around **e4** is dropped',
    args: ENGINE_GAME, input: '**e4**\nquit\n', passes: playsTheMove },
  { label: 'UCI is matched in any case', args: ENGINE_GAME, input: 'E2E4\nquit\n', passes: playsTheMove },
  { label: 'a check mark is dropped only at the end: +e4 is no move', args: ENGINE_GAME, input: '+e4\nquit\n',
    passes: refuses('+e4') },
  { label: 'a line that names no legal move gets the pinned reply', args: ENGINE_GAME, input: 'e9\nquit\n',
    passes: r => r.status === 0 && r.stdout.includes(notAMove('e9')) },
  { label: 'help prints the pinned help line', args: ENGINE_GAME, input: 'help\nquit\n',
    passes: r => r.status === 0 && r.stdout.includes(HELP_LINE) },
  { label: 'about in a game prints the pinned text', args: ENGINE_GAME, input: 'about\nquit\n',
    passes: r => r.status === 0 && r.stdout.includes(PINNED.about) },
  { label: 'the game start banner ends with the pinned line', args: ENGINE_GAME, input: 'quit\n',
    passes: r => r.status === 0 && r.stdout.includes(`${PINNED.bannerEnd}\n`) },
];

const AGAINST_THE_AGENT = ['--opponent', 'claude', '--color', 'b', '--depth', '1'];
const PLAYS_E4 = 'Claude Code plays e4\n';
// ports/SPEC.md: how long a port keeps reading an agent's pipes after the agent has exited.
const PIPE_GRACE_MS = 2000;
// Time to start one agent run (the port's attempt and the agent's process) on a slow runner.
const START_MARGIN_MS = 3000;
// One answer and the pipe grace, or two attempts that are each stopped at once, with time to start them.
export const PROMPT_MS = PIPE_GRACE_MS + 2 * START_MARGIN_MS;
// The over-cap agent stays alive this long unless the port kills it: far past PROMPT_MS, so only a kill is prompt,
// and short enough that two attempts without a kill still end inside AGENT_RUN_TIMEOUT_MS.
export const OVER_CAP_LINGER_MS = 3 * PROMPT_MS;
/** @param {string} snippet */
const fallback = snippet => `claude did not answer with a legal move (${snippet}); the engine plays instead.\n`;
/** @param {string} line @returns {(r: RunResult) => boolean} */
const printsLine = line => r => r.status === 0 && r.stdout.includes(line);
/** @param {string} line @returns {(r: RunResult) => boolean} */
const printsLinePromptly = line => r => printsLine(line)(r) && r.elapsedMs < PROMPT_MS;
const REPLACED = '\ufffd';

/** @param {string} label @param {string} behaviour @param {(r: RunResult) => boolean} passes @returns {AgentCheck} */
const againstAgent = (label, behaviour, passes) =>
  ({ label, behaviour, args: AGAINST_THE_AGENT, input: 'quit\n', passes });
/** @param {RunResult} r */
const playsTheEngine = r =>
  r.status === 0 && /against Gnomus engine/.test(r.stdout) && !r.stdout.includes('is thinking');
/**
 * --agents with HOME and USERPROFILE set as given; ports/SPEC.md: the home folder is HOME, else USERPROFILE.
 * @param {string} label @param {HomeSetting} home @param {HomeSetting} userProfile @param {string} state
 * @returns {AgentCheck}
 */
const detectedWithHomes = (label, home, userProfile, state) => ({
  label, behaviour: 'move', homes: { home, userProfile }, args: ['--agents'], input: '',
  passes: r => r.status === 0 && new RegExp(`^claude ${state} `, 'm').test(r.stdout),
});
/** @param {string} label @param {string} answer @param {(r: RunResult) => boolean} passes @returns {AgentCheck} */
const answeringTheOpponentQuestion = (label, answer, passes) =>
  ({ label, behaviour: 'move', args: ['--color', 'b', '--depth', '1'], input: `${answer}\nquit\n`, passes });
const SIGNED_IN = /** @type {const} */ ({ home: 'signed-in', userProfile: 'signed-in' });

/**
 * A game the human plays as White against the fake agent answering with `replies` in turn, to one of the endings
 * SPEC.md pins. `status` is the reference engine's verdict on the final position.
 * @typedef {{ label: string, human: string[], replies: string[], status: import('../../src/chess.js').Status,
 *   last: string }} GameEnding
 */
/** @type {GameEnding[]} */
export const GAME_ENDINGS = [
  { label: "scholar's mate", human: ['e4', 'Bc4', 'Qh5', 'Qxf7'], replies: ['e5', 'Nc6', 'Nf6'],
    status: 'checkmate', last: PINNED.gameOver.whiteMates },
  { label: "fool's mate", human: ['f3', 'g4'], replies: ['e5', 'Qh4'], status: 'checkmate',
    last: PINNED.gameOver.blackMates },
  { label: "Sam Loyd's ten-move stalemate",
    human: ['e3', 'Qh5', 'Qxa5', 'h4', 'Qxc7', 'Qxd7', 'Qxb7', 'Qxb8', 'Qxc8', 'Qe6'],
    replies: ['a5', 'Ra6', 'h5', 'Rah6', 'f6', 'Kf7', 'Qd3', 'Qh7', 'Kg6'],
    status: 'stalemate', last: PINNED.gameOver.stalemate },
  { label: 'threefold repetition', human: ['Nf3', 'Ng1', 'Nf3', 'Ng1'], replies: ['Nf6', 'Ng8', 'Nf6', 'Ng8'],
    status: 'draw', last: PINNED.gameOver.draw },
];
/** @param {GameEnding} ending @returns {AgentCheck} */
const playedToTheEnd = ({ label, human, replies, last }) => ({
  label: `a game to ${label} ends with the pinned line`, behaviour: 'scripted', replies,
  args: ['--opponent', 'claude', '--color', 'w', '--depth', '1'], input: `${human.join('\n')}\nquit\n`,
  passes: r => r.status === 0 && r.stdout.endsWith(`\n${last}\n`),
});

/** @type {AgentCheck[]} */
export const AGENT_CHECKS = [
  againstAgent('a legal answer is played and announced', 'move', printsLine(PLAYS_E4)),
  againstAgent('a no-break space after MOVE: is a space', 'no-break space', printsLine(PLAYS_E4)),
  againstAgent('an ideographic space after MOVE: is a space', 'ideographic space', printsLine(PLAYS_E4)),
  againstAgent('the shared hostile reply still names its move', 'shared hostile reply', printsLine(PLAYS_E4)),
  againstAgent('an exit status other than 0 is still an answer', 'error status', printsLine(PLAYS_E4)),
  againstAgent('text beyond Latin-1 is quoted as UTF-8, whatever the console encoding', 'text beyond Latin-1',
    printsLine(fallback('\u4e2d\u6587 \u{1f600} no move here'))),
  againstAgent('a long reply is quoted to its first 120 code points, not bytes or UTF-16 units', 'long reply',
    printsLine(fallback('\u{1f600}'.repeat(120)))),
  againstAgent('a raw C1 byte is not UTF-8 and is shown as U+FFFD', 'raw C1 byte',
    printsLine(fallback(`${REPLACED}31mhi`))),
  againstAgent('each maximal invalid UTF-8 subsequence is one U+FFFD', 'invalid UTF-8',
    printsLine(fallback('a?b???c??d?e?f??g?h??i?'.replaceAll('?', REPLACED)))),
  againstAgent('output over the cap fails the attempt and stops the agent at once', 'output over the cap',
    printsLinePromptly(fallback('output over 1 MiB'))),
  { ...againstAgent('a child holding the pipes after the agent exited costs only the grace', 'child holding the pipes',
    printsLinePromptly(PLAYS_E4)), survivor: true },
  againstAgent('stdout and stderr are decoded each on its own', 'character split across the streams',
    printsLine(fallback(REPLACED + REPLACED))),
  { label: 'an empty answer to the opponent question is the engine, even with an agent signed in', behaviour: 'move',
    homes: SIGNED_IN, args: ['--depth', '1'], input: 'w\n\nquit\n', passes: playsTheEngine },
  answeringTheOpponentQuestion('an installed agent is chosen by its id, signed in or not', 'claude',
    printsLine(PLAYS_E4)),
  answeringTheOpponentQuestion('a number is no answer to the opponent question', '1', playsTheEngine),
  answeringTheOpponentQuestion('an answer that names no listed opponent is the engine', 'nobody', playsTheEngine),
  detectedWithHomes('HOME wins over USERPROFILE', 'signed-in', 'empty', 'ready'),
  detectedWithHomes('a set HOME hides a signed-in USERPROFILE', 'empty', 'signed-in', 'installed'),
  detectedWithHomes('USERPROFILE stands in when HOME is unset', 'unset', 'signed-in', 'ready'),
  detectedWithHomes('a relative HOME counts for nothing, even pointing at a sign-in', 'relative', 'signed-in',
    'installed'),
  detectedWithHomes('neither folder signed in is installed, whatever the OS profile holds', 'empty', 'empty',
    'installed'),
  ...GAME_ENDINGS.map(playedToTheEnd),
];

/** @type {Check[]} ports/SPEC.md: with every agent missing, --agents and the game start print the no-agent line. */
export const NO_AGENT_CHECKS = [
  { label: '--agents with no agent installed prints the pinned line', args: ['--agents'],
    passes: printsLine(`${PINNED.noAgent}\n`) },
  { label: 'a game started with no agent installed prints the pinned line', args: ENGINE_GAME,
    passes: printsLine(`${PINNED.noAgent}\n`) },
];

/** @type {(r: RunResult) => boolean} ports/SPEC.md: one line on stderr and exit status 1. */
export const reportsAClosedStdout = r => r.status === 1 && /^gnomuschess: [^\r\n]*\n?$/.test(r.stderr);

/**
 * ports/SPEC.md: a line ends with a line feed alone on every OS, so output is compared byte for byte.
 * @type {(r: RunResult) => boolean}
 */
// Only a CR right before a LF is a line ending; a lone CR can be the player's own input echoed back.
export const endsLinesWithLineFeeds = r => !r.stdout.includes('\r\n') && !r.stderr.includes('\r\n');
/** @param {(r: RunResult) => boolean} passes @param {RunResult} r */
const conforms = (passes, r) => passes(r) && endsLinesWithLineFeeds(r);

const FAKE_AGENT = fileURLToPath(new URL('fake-agent.mjs', import.meta.url));
// npm installs its shims under the user's profile, whose name need not be ASCII, nor fit the ANSI code page.
const AGENT_FOLDER = 'bin-Jos\u00e9-\u0416\u0435\u043d\u044f-\u4e2d\u6587';
// Agent auth variables and the "inside an agent" marker would leak the developer's own setup into the checks.
const HIDDEN_VARIABLES = new Set(['PATH', 'HOME', 'USERPROFILE', 'CLAUDECODE', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY',
  'GEMINI_API_KEY']);

/**
 * Installs the fake agent as `claude` in a new folder, the way each OS finds it: an npm-style .cmd shim on Windows,
 * an executable script elsewhere. Returns the folder that holds the agent's folder, an empty home and a signed-in one.
 */
function installFakeAgent() {
  // Under the repository, not the temp folder: the relative-HOME check needs a path relative to the working
  // directory, and Windows has none for another drive (GitHub's runners keep TEMP on C: and the checkout on D:).
  mkdirSync(BUILD_DIR, { recursive: true });
  const root = mkdtempSync(join(BUILD_DIR, 'gnomus-conformance-'));
  const bin = join(root, AGENT_FOLDER);
  mkdirSync(bin);
  mkdirSync(join(root, 'home'));
  mkdirSync(join(root, 'signed-in-home'));
  writeFileSync(join(root, 'signed-in-home', '.claude.json'), '{}');
  if (process.platform === 'win32') {
    copyFileSync(FAKE_AGENT, join(bin, 'claude.mjs'));
    writeFileSync(join(bin, 'claude.cmd'), '@ECHO off\r\n"%_prog%" "%dp0%\\claude.mjs" %*\r\n');
  } else {
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" "$@"\n`, { mode: 0o755 });
  }
  return root;
}

/**
 * The value HOME or USERPROFILE gets; ports run from the repository root, so a relative path is resolved from there.
 * @param {string} root @param {HomeSetting} setting @returns {string | undefined}
 */
function homeValue(root, setting) {
  if (setting === 'unset') return undefined;
  if (setting === 'relative') return relative(process.cwd(), join(root, 'signed-in-home'));
  return join(root, setting === 'signed-in' ? 'signed-in-home' : 'home');
}

/** This process's environment without PATH, the home folders and the agent variables. */
const withoutAgentSetup = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !HIDDEN_VARIABLES.has(name.toUpperCase())));

/**
 * The environment for a run with no agent installed: PATH, HOME and USERPROFILE are one empty folder.
 * @param {string} root
 */
function noAgentEnv(root) {
  const empty = join(root, 'home');
  return { ...withoutAgentSetup(), PATH: empty, HOME: empty, USERPROFILE: empty };
}

/**
 * A port command whose program is named without a folder, with that program's path on this process's PATH, so
 * the port still starts under a PATH that holds nothing.
 * @param {string[]} command
 */
function withAbsoluteProgram([program, ...rest]) {
  if (program.includes('/') || program.includes('\\')) return [program, ...rest];
  const names = process.platform === 'win32' ? [`${program}.exe`] : [program];
  const found = (process.env.PATH ?? '').split(delimiter).filter(dir => dir && isAbsolute(dir))
    .flatMap(dir => names.map(name => join(dir, name))).find(existsSync);
  if (!found) throw new Error(`${program} is not on PATH`);
  return [found, ...rest];
}

/**
 * The environment for a run with the fake agent installed.
 * @param {string} root @param {AgentCheck} check @param {string} marker where a surviving child would write
 */
function agentEnv(root, check, marker) {
  const { home, userProfile } = check.homes ?? { home: 'empty', userProfile: 'empty' };
  const homes = Object.entries({ HOME: homeValue(root, home), USERPROFILE: homeValue(root, userProfile) })
    .filter(([, value]) => value !== undefined);
  return { ...withoutAgentSetup(), ...Object.fromEntries(homes),
    PATH: [join(root, AGENT_FOLDER), dirname(process.execPath), process.env.PATH].join(delimiter),
    GNOMUS_FAKE_AGENT: check.behaviour, GNOMUS_FAKE_MARKER: marker,
    GNOMUS_FAKE_SURVIVE_MS: String(SURVIVOR_MARKER_MS), GNOMUS_FAKE_LINGER_MS: String(OVER_CAP_LINGER_MS),
    GNOMUS_FAKE_REPLIES: (check.replies ?? []).join(' ') };
}

/**
 * The port's exit status and output when its stdout is closed before it writes: --perft 4 takes long enough to
 * start that the pipe is gone by the time it prints.
 * @param {string[]} command @returns {Promise<RunResult>}
 */
function runWithClosedStdout([cmd, ...pre]) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(cmd, [...pre, '--perft', '4'], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.destroy();
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout: '', stderr, elapsedMs: Date.now() - started }));
  });
}

// One pipe for stdout and stderr, as Git Bash's 2>&1 gives: on Windows a named pipe, which is overlapped, and whose
// file object a runtime may bind to its I/O completion port only once per process.
const SHARED_PIPE_ARGS = ['--perft', '1'];
const SHARED_PIPE_LINE = '20';

/**
 * The port's output when stdout and stderr are one and the same pipe.
 * @param {string[]} command @returns {Promise<RunResult>}
 */
function runWithSharedPipe([cmd, ...pre]) {
  const address = process.platform === 'win32'
    ? `\\\\.\\pipe\\gnomus-conformance-${process.pid}`
    : join(tmpdir(), `gnomus-conformance-${process.pid}.sock`);
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let output = '';
    const server = createServer(reader => { reader.setEncoding('utf8').on('data', chunk => { output += chunk; }); });
    server.on('error', reject);
    server.listen(address, () => {
      const pipe = connect(address, () => {
        const child = spawn(cmd, [...pre, ...SHARED_PIPE_ARGS], { stdio: ['ignore', pipe, pipe] });
        child.on('error', reject);
        child.on('exit', status => {
          const elapsedMs = Date.now() - started;
          setTimeout(() => {
            pipe.destroy();
            server.close();
            resolve({ status, stdout: output, stderr: '', elapsedMs });
          }, DRAIN_MS);
        });
      });
    });
  });
}

/**
 * Runs that set up the port's standard streams themselves rather than through spawnSync.
 * @type {Array<{ label: string, run: (command: string[]) => Promise<RunResult>, passes: (r: RunResult) => boolean }>}
 */
const STREAM_CHECKS = [
  { label: 'a closed stdout', run: runWithClosedStdout, passes: reportsAClosedStdout },
  { label: 'stdout and stderr on one pipe', run: runWithSharedPipe, passes: prints(SHARED_PIPE_LINE) },
];

// After a port exits, how long its last output may take to arrive through the pipe.
const DRAIN_MS = 500;
// The child the fake agent leaves behind writes its marker this long after it starts, well after the grace in which
// every port must kill it, then exits.
const SURVIVOR_MARKER_MS = 2 * PIPE_GRACE_MS;
const SURVIVOR_MARGIN_MS = 1000;
// ports/SPEC.md: on POSIX the C# port cannot start the agent in its own process group (docs/ENGINEERING.md, Gaps).
// Windows cannot reach a process whose parent has exited, so the check runs on POSIX only.
const SURVIVOR_GAPS = new Set(['csharp']);
const AGENT_RUN_TIMEOUT_MS = 60_000;

/**
 * A game against the fake agent, timed to the port's own exit. On Windows the Rust and C# runtimes start the
 * agent with every inheritable handle, the port's own stdout among them, so a child the agent leaves behind can
 * hold that pipe open after the port has exited (docs/ENGINEERING.md, Gaps); the gate times the port, not that child.
 * @param {string[]} command @param {AgentCheck} check @param {NodeJS.ProcessEnv} env @returns {Promise<RunResult>}
 */
function runAgainstFakeAgent([cmd, ...pre], check, env) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(cmd, [...pre, ...check.args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', elapsedMs = 0, settled = false;
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => child.kill(), AGENT_RUN_TIMEOUT_MS);
    /** @param {number | null} status */
    const finish = status => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ status, stdout, stderr, elapsedMs });
    };
    child.on('error', reject);
    child.on('exit', status => {
      elapsedMs = Date.now() - started;
      setTimeout(() => finish(status), DRAIN_MS);
    });
    child.on('close', finish);
    child.stdin.end(check.input);
  });
}

const exe = (/** @type {string} */ p) => (process.platform === 'win32' ? `${p}.exe` : p);
const PORTS = {
  python: ['python', 'ports/python/gnomuschess.py'],
  go: [exe('build/bin/go-gnomuschess')],
  rust: [exe('ports/rust/target/release/gnomuschess')],
  cpp: [exe('build/bin/cpp-gnomuschess')],
  csharp: ['dotnet', 'build/csharp/gnomuschess.dll'],
};
const RUN_TIMEOUT_MS = 300_000;
// The ports run from the repository root; build/ is git-ignored scratch.
const BUILD_DIR = join(process.cwd(), 'build');

// stdin is empty unless given, so a port that wrongly starts a game reads the end of input instead of waiting.
/**
 * @param {string[]} command @param {string[]} args @param {string | Buffer} [input] @param {NodeJS.ProcessEnv} [env]
 * @returns {RunResult}
 */
function run([cmd, ...pre], args, input = '', env = process.env) {
  const started = Date.now();
  const r = spawnSync(cmd, [...pre, ...args], { encoding: 'utf8', input, env, timeout: RUN_TIMEOUT_MS });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, elapsedMs: Date.now() - started };
}

/** @param {number} time a Date.now() value @returns {Promise<void>} */
const sleepUntil = time => new Promise(resolve => { setTimeout(resolve, Math.max(0, time - Date.now())); });

/** @param {string} port @param {string} label @param {RunResult} r */
const failure = (port, label, r) => `${port}: ${label}: exit ${r.status} after ${r.elapsedMs} ms, ` +
  `stdout ${JSON.stringify(r.stdout.trim().slice(-400))}, stderr ${JSON.stringify(r.stderr.trim().slice(-400))}`;

/**
 * The agent tier for one port; returns what failed. On POSIX a child the agent leaves behind must die with its
 * process group, so its marker must never appear.
 * @param {string} port @param {string[]} command @param {string} agentRoot
 * @returns {Promise<string[]>}
 */
async function agentProblems(port, command, agentRoot) {
  /** @type {string[]} */
  const problems = [];
  const marker = join(agentRoot, `survivor-${port}`);
  for (const check of AGENT_CHECKS) {
    const started = Date.now();
    const r = await runAgainstFakeAgent(command, check, agentEnv(agentRoot, check, marker));
    if (!conforms(check.passes, r)) problems.push(failure(port, check.label, r));
    if (!check.survivor || process.platform === 'win32' || SURVIVOR_GAPS.has(port)) continue;
    await sleepUntil(started + SURVIVOR_MARKER_MS + SURVIVOR_MARGIN_MS);
    if (existsSync(marker)) problems.push(`${port}: ${check.label}: the child outlived the grace (no group kill)`);
  }
  return problems;
}

/**
 * Every tier for one port; returns what failed.
 * @param {string} port @param {string[]} command @param {Check[]} checks @param {string} agentRoot
 * @returns {Promise<string[]>}
 */
async function portProblems(port, command, checks, agentRoot) {
  /** @type {string[]} */
  const problems = [];
  for (const { label, args, passes } of checks) {
    const r = run(command, args);
    if (!conforms(passes, r)) problems.push(failure(port, label, r));
  }
  for (const { label, args, input, passes } of GAME_CHECKS) {
    const r = run(command, args, input);
    if (!conforms(passes, r)) problems.push(failure(port, label, r));
  }
  problems.push(...await agentProblems(port, command, agentRoot));
  const bare = withAbsoluteProgram(command), env = noAgentEnv(agentRoot);
  for (const { label, args, passes } of NO_AGENT_CHECKS) {
    const r = run(bare, args, '', env);
    if (!conforms(passes, r)) problems.push(failure(port, label, r));
  }
  for (const { label, run: runWithStreams, passes } of STREAM_CHECKS) {
    const r = await runWithStreams(command);
    if (!conforms(passes, r)) problems.push(failure(port, label, r));
  }
  return problems;
}

async function main() {
  const rows = readPerftTable(), cases = readFenCases();
  const fails = referenceProblems(rows, cases);
  const checks = portChecks(rows, cases);
  const agentRoot = installFakeAgent();
  try {
    for (const [port, command] of Object.entries(PORTS)) {
      const bin = command[command.length - 1];
      if (!existsSync(bin)) { fails.push(`${port}: not built (${bin})`); continue; }
      fails.push(...await portProblems(port, command, checks, agentRoot));
    }
  } finally {
    rmSync(agentRoot, { recursive: true, force: true });
  }
  if (fails.length) {
    console.error(fails.join('\n'));
    return 1;
  }
  const perPort = checks.length + GAME_CHECKS.length + AGENT_CHECKS.length + NO_AGENT_CHECKS.length +
    STREAM_CHECKS.length;
  const agree = `the reference and ${Object.keys(PORTS).length} ports agree with SPEC.md, fen-cases.txt and each other`;
  console.log(`${agree}: ${perPort} checks per port`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main();
