// @ts-check
// The CI gate scripts as specifications: each table row is one input and the verdict the gate must reach.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Chess } from '../../src/chess.js';
import { ABOUT, NO_AGENT, REPO } from '../../src/platform.js';
import { lockfileProblems } from './check-lockfile.mjs';
import {
  AGENT_CHECKS, ANSWERS, GAME_CHECKS, GAME_ENDINGS, HELP_LINE, NO_AGENT_CHECKS, PINNED, USAGE_ERRORS, USAGE_EXIT,
  OVER_CAP_LINGER_MS, PROMPT_MS, endsLinesWithLineFeeds, notAMove, portChecks, referenceProblems, reportsAClosedStdout,
} from './conformance.mjs';
import {
  parseFenCases, parsePerftTable, parsePinnedLines, readFenCases, readPerftTable, readPinnedLines,
} from './spec-fixtures.mjs';

const FAKE_AGENT = fileURLToPath(new URL('fake-agent.mjs', import.meta.url));

describe('check-lockfile: every package comes from the npm registry with sha512', () => {
  const good = { resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz', integrity: 'sha512-abc' };

  test('accepts registry packages, the project itself and workspace links', () => {
    const packages = { '': {}, 'node_modules/a': good, 'node_modules/w': { link: true } };
    assert.deepEqual(lockfileProblems({ packages }), []);
  });

  /** @type {Array<[string, object, string]>} */
  const bad = [
    ['a git dependency', { resolved: 'git+https://example.com/a.git' },
      'node_modules/a: resolved from git+https://example.com/a.git'],
    ['a package with no source', {}, 'node_modules/a: resolved from nowhere'],
    ['a sha1 integrity', { ...good, integrity: 'sha1-abc' }, 'node_modules/a: no sha512 integrity'],
  ];
  for (const [what, entry, problem] of bad) {
    test(`refuses ${what}`, () => {
      assert.deepEqual(lockfileProblems({ packages: { 'node_modules/a': entry } }), [problem]);
    });
  }
});

describe('spec-fixtures: the shared tables', () => {
  test('reads a perft row as counts by depth', () => {
    assert.deepEqual(parsePerftTable('| `8/8/8/8/8/8/8/K6k w - - 0 1` | 1:3 2:9 |'),
      [{ fen: '8/8/8/8/8/8/8/K6k w - - 0 1', counts: [3, 9] }]);
  });

  test('refuses a perft row that skips a depth', () => {
    assert.throws(() => parsePerftTable('| `8/8/8/8/8/8/8/K6k w - - 0 1` | 1:3 3:27 |'), /depths must run 1, 2, 3/);
  });

  test('refuses a text without a perft table', () => {
    assert.throws(() => parsePerftTable('# no table'), /no perft table/);
  });

  test('reads FEN cases and skips comments and blank lines', () => {
    assert.deepEqual(parseFenCases('# note\n\naccept | why | fen a\r\nrefuse | why not | fen b\n'), [
      { accept: true, reason: 'why', fen: 'fen a' },
      { accept: false, reason: 'why not', fen: 'fen b' },
    ]);
  });

  test('reads \\u{hex} in a FEN as that character, so the file holds no invisible text', () => {
    const [tab, space, noBreak] = parseFenCases('refuse | a | x\\u{9}y\nrefuse | b | \\u{20}x\nrefuse | c | x\\u{A0}y');

    assert.equal(tab.fen, 'x\ty');
    assert.equal(space.fen, ' x');
    assert.equal(noBreak.fen, 'x\u00a0y');
  });

  for (const line of ['maybe | why | fen', 'accept | fen only']) {
    test(`refuses the malformed case ${JSON.stringify(line)}`, () => {
      assert.throws(() => parseFenCases(line), /not a FEN case/);
    });
  }

  const PINNED_SPEC = [
    '`about` (in game) and `--about` print exactly:', '', '```', 'line one', '  line two', '```', '',
    'When no agent is installed (every agent `missing`), the game start and `--agents` also print:',
    '`Nothing here`', "The game start banner ends with `Type 'about' for more.`",
    'A FEN that fails the check below prints the line `tool: bad FEN` to stderr, nothing to stdout, and exits 2.',
    'When the game is over, the last board is followed by one line: `Checkmate. White wins.` (or `Black wins.`),',
    '`Stalemate. Draw.`, or `Draw.` for the 50-move rule, threefold repetition and insufficient material.',
  ].join('\r\n');

  test('reads the pinned lines, with the Black win spelled out in full', () => {
    assert.deepEqual(parsePinnedLines(PINNED_SPEC), {
      about: 'line one\n  line two\n', noAgent: 'Nothing here', bannerEnd: "Type 'about' for more.",
      badFen: 'tool: bad FEN', gameOver: { whiteMates: 'Checkmate. White wins.', blackMates: 'Checkmate. Black wins.',
        stalemate: 'Stalemate. Draw.', draw: 'Draw.' },
    });
  });

  for (const [what, cut] of [['about text', '```'], ['no-agent line', 'When no agent'],
    ['banner ending', 'The game start'], ['bad-FEN line', 'A FEN that fails'],
    ['game-over sentence', 'When the game is over']]) {
    test(`refuses a SPEC text without the ${what}`, () => {
      assert.throws(() => parsePinnedLines(PINNED_SPEC.replaceAll(cut, 'x')), new RegExp(`no ${what} found`));
    });
  }

  test('refuses a game-over sentence that quotes fewer than four lines', () => {
    assert.throws(() => parsePinnedLines(PINNED_SPEC.replace('`Draw.`', 'Draw.')), /fewer than four lines/);
  });

  test('SPEC pins the about and no-agent wording the web game shows', () => {
    const { about, noAgent } = readPinnedLines();

    assert.equal(noAgent, NO_AGENT);
    assert.equal(about, [`gnomus chess - ${REPO}`, ...ABOUT.map(a => `  ${a.url} - ${a.line}`), ''].join('\n'));
  });

  test('the files in ports/ hold the five SPEC positions and both verdicts', () => {
    const cases = readFenCases();

    assert.equal(readPerftTable().length, 5);
    assert.deepEqual([...new Set(cases.map(c => c.accept))].sort(), [false, true]);
  });
});

describe('conformance: the reference engine against the shared tables', () => {
  test('the reference engine agrees with SPEC.md and fen-cases.txt', () => {
    assert.deepEqual(referenceProblems(readPerftTable(), readFenCases()), []);
  });

  test('a perft count the reference does not produce is reported', () => {
    const rows = [{ fen: '8/8/8/8/8/8/8/K6k w - - 0 1', counts: [4] }];

    assert.deepEqual(referenceProblems(rows, []),
      ['reference: perft 1 of 8/8/8/8/8/8/8/K6k w - - 0 1 is 3, SPEC says 4']);
  });

  test('a verdict the reference does not reach is reported', () => {
    const cases = [{ accept: true, reason: 'two white kings', fen: 'K3k3/8/8/8/8/8/8/4K3 w - - 0 1' }];

    assert.deepEqual(referenceProblems([], cases),
      ['reference: refuses two white kings: K3k3/8/8/8/8/8/8/4K3 w - - 0 1']);
  });
});

describe('conformance: the expected answers', () => {
  const checks = portChecks([{ fen: '8/8/8/8/8/8/8/K6k w - - 0 1', counts: [3, 9] }], [
    { accept: true, reason: 'bare kings', fen: '8/8/8/8/8/8/8/K6k w - - 0 1' },
    { accept: false, reason: 'no kings', fen: '8/8/8/8/8/8/8/8 w - - 0 1' },
  ]);
  /** @param {string} label */
  const check = label => {
    const found = checks.find(c => c.label === label);
    assert.ok(found, label);
    return found;
  };
  /** @param {number | null} status @param {string} stdout @param {string} [stderr] */
  const result = (status, stdout, stderr = '') => ({ status, stdout, stderr, elapsedMs: 0 });
  const ok = (/** @type {string} */ stdout) => result(0, stdout);

  test('perft runs each row at its deepest depth and wants the literal count', () => {
    const perft = check('perft 2 of 8/8/8/8/8/8/8/K6k w - - 0 1');

    assert.deepEqual(perft.args, ['--perft', '2', '8/8/8/8/8/8/8/K6k', 'w', '-', '-', '0', '1']);
    assert.ok(perft.passes(ok('9\n')));
    assert.equal(perft.passes(ok('3\n')), false);
  });

  test('a fixed answer must be the line and its line feed, byte for byte', () => {
    const perft = check('perft 2 of 8/8/8/8/8/8/8/K6k w - - 0 1');

    assert.equal(perft.passes(ok('9')), false);
    assert.equal(perft.passes(ok(' 9\n')), false);
    assert.equal(perft.passes(ok('9\n\n')), false);
  });

  test('a CRLF line ending in stdout or stderr fails, whatever the check', () => {
    assert.ok(endsLinesWithLineFeeds(result(0, 'claude missing -\ncodex missing -\n', 'gnomuschess: bad FEN\n')));
    assert.equal(endsLinesWithLineFeeds(ok('claude missing -\r\ncodex missing -\n')), false);
    assert.equal(endsLinesWithLineFeeds(result(USAGE_EXIT, '', 'gnomuschess: bad FEN\r\n')), false);
    assert.ok(endsLinesWithLineFeeds(ok(notAMove('e4\r'))), 'a lone CR echoed from the input is not a line ending');
  });

  test('an accepted FEN must give the reference perft 1', () => {
    assert.ok(check('accepts bare kings').passes(ok('3\n')));
    assert.equal(check('accepts bare kings').passes(result(USAGE_EXIT, '', 'bad FEN')), false);
  });

  test('a refused FEN must print the pinned bad-FEN line alone on stderr, exit 2 and print nothing', () => {
    const refused = check('--bestmove bad FEN, no kings');

    assert.ok(refused.passes(result(USAGE_EXIT, '', `${PINNED.badFen}\n`)));
    assert.equal(refused.passes(result(USAGE_EXIT, '', 'usage')), false);
    assert.equal(refused.passes(ok('0')), false);
  });

  /** @type {Array<[string, string]>} */
  const otherBadFenReports = [
    ['the FEN after the pinned line', `${PINNED.badFen} "8/8/8/8/8/8/8/8 w - - 0 1"\n`],
    ['the usage text after the pinned line', `${PINNED.badFen}\nusage: gnomuschess --perft DEPTH [FEN]\n`],
    ['no program-name prefix', 'bad FEN: 8/8/8/8/8/8/8/8 w - - 0 1\n'],
    ['no line feed', PINNED.badFen],
  ];
  for (const [what, stderr] of otherBadFenReports) {
    test(`a refused FEN fails with ${what}`, () => {
      assert.equal(check('--perft bad FEN, no kings').passes(result(USAGE_EXIT, '', stderr)), false);
    });
  }

  test('every usage error and every fixed answer is checked', () => {
    for (const args of USAGE_ERRORS) assert.ok(checks.some(c => c.args === args), JSON.stringify(args));
    for (const [label] of ANSWERS) check(label);
  });

  test('a usage error must leave stdout empty', () => {
    const usage = check(`usage error for ${JSON.stringify(USAGE_ERRORS[0])}`);

    assert.ok(usage.passes(result(USAGE_EXIT, '', 'usage: ...')));
    assert.equal(usage.passes(result(USAGE_EXIT, 'usage: ...')), false);
  });

  test('--about must print the text SPEC pins, not merely the same text in every port', () => {
    assert.ok(check('--about prints the pinned text').passes(ok(PINNED.about)));
    assert.equal(check('--about prints the pinned text').passes(ok(PINNED.about.replace(' - ', ': '))), false);
  });
});

describe('conformance: -h and --help print the usage, and reading stops there', () => {
  const checks = portChecks([], []);
  /** @param {number | null} status @param {string} stdout @param {string} [stderr] */
  const result = (status, stdout, stderr = '') => ({ status, stdout, stderr, elapsedMs: 0 });

  for (const args of [['-h'], ['--help'], ['--help', '--bogus']]) {
    test(`${args.join(' ')} must print the usage to stdout and exit 0`, () => {
      const help = checks.find(c => c.label === `${args.join(' ')} prints the usage to stdout`);

      assert.deepEqual(help?.args, args);
      assert.ok(help.passes(result(0, 'usage: gnomuschess ...')));
      assert.equal(help.passes(result(0, '', 'usage: gnomuschess')), false);
      assert.equal(help.passes(result(USAGE_EXIT, 'usage: gnomuschess ...')), false);
    });
  }
});

/** @param {number | null} status @param {string} stdout @param {number} [elapsedMs] */
const result = (status, stdout, elapsedMs = 0) => ({ status, stdout, stderr: '', elapsedMs });
/** @param {Array<import('./conformance.mjs').GameCheck>} list @param {string} start */
const find = (list, start) => {
  const found = list.find(c => c.label.startsWith(start));
  assert.ok(found, start);
  return found;
};

describe('conformance: the lines ports/SPEC.md pins in a game', () => {
  test('a line that names no legal move must get the pinned reply, word for word', () => {
    const reply = find(GAME_CHECKS, 'a line that names no legal move');

    assert.ok(reply.passes(result(0, `White to move> ${notAMove('e9')}`)));
    assert.equal(reply.passes(result(0, 'Illegal or unknown move "e9". Type moves to list legal moves.\n')), false,
      'Go, Rust and C# used to word it their own way');
  });

  test('help must print the pinned help line, help command included', () => {
    const help = find(GAME_CHECKS, 'help prints the pinned help line');

    assert.ok(help.passes(result(0, `White to move> ${HELP_LINE}`)));
    assert.equal(help.passes(result(0, HELP_LINE.replace('about, help, quit', 'about, quit'))), false,
      'Python and Rust used to leave help out');
  });

  const playsOneMove = 'White to move> Black to move...\nGnomus engine plays e5\n';
  const refused = (/** @type {string} */ line) => `White to move> ${notAMove(line)}White to move> Bye.\n`;
  /** @type {Array<[string, string, string]>} the check, its input line, and an output that would break it */
  const humanInput = [
    ['a move is matched as an agent move is', '**e4**', refused('**e4**')],
    ['UCI is matched in any case', 'E2E4', refused('E2E4')],
  ];
  for (const [start, line, broken] of humanInput) {
    test(`${start}: ${line} must be played, not refused`, () => {
      const check = find(GAME_CHECKS, start);

      assert.equal(check.input, `${line}\nquit\n`);
      assert.ok(check.passes(result(0, playsOneMove)));
      assert.equal(check.passes(result(0, broken)), false);
    });
  }

  test('a check mark before the move is no decoration: +e4 must be refused', () => {
    const leading = find(GAME_CHECKS, 'a check mark is dropped only at the end');

    assert.equal(leading.input, '+e4\nquit\n');
    assert.ok(leading.passes(result(0, refused('+e4'))));
    assert.equal(leading.passes(result(0, playsOneMove)), false);
  });
});

describe('conformance: games played to each pinned ending', () => {
  for (const { label, human, replies, status, last } of GAME_ENDINGS) {
    test(`${label} is legal, ends only on its last move, and ends the way its pinned line says`, () => {
      const game = new Chess();
      const plies = human.flatMap((move, i) => [move, replies[i]]).filter(move => move !== undefined);

      plies.forEach((san, i) => {
        assert.equal(game.status(), 'playing', `over before ply ${i + 1}`);
        const move = game.moves().find(m => game.san(m).replace(/[+#]$/, '') === san);
        assert.ok(move, `${san} is legal at ply ${i + 1}`);
        game.move(move);
      });

      assert.equal(game.status(), status);
      const { whiteMates, blackMates, stalemate, draw } = PINNED.gameOver;
      const pinnedLine = { checkmate: game.turn === 'b' ? whiteMates : blackMates, stalemate, draw, playing: '' };
      assert.equal(last, pinnedLine[status]);
    });
  }

  test('every pinned ending is reached by one game', () => {
    assert.deepEqual(GAME_ENDINGS.map(e => e.last).sort(), Object.values(PINNED.gameOver).sort());
  });

  test('the final line must be the pinned one, on a line of its own, and the last thing printed', () => {
    const repetition = find(AGENT_CHECKS, 'a game to threefold repetition');

    assert.ok(repetition.passes(result(0, '1  R N B Q K B N R\nDraw.\n')));
    assert.equal(repetition.passes(result(0, '1  R N B Q K B N R\nStalemate. Draw.\n')), false);
    assert.equal(repetition.passes(result(0, 'Draw.\nWhite to move> ')), false);
  });

  test('the fake agent answers each Black turn with the next scripted reply', () => {
    const env = { ...process.env, GNOMUS_FAKE_AGENT: 'scripted', GNOMUS_FAKE_REPLIES: 'e5 Nc6 Nf6' };
    /** @param {string} history */
    const reply = history => {
      const prompt = `Position\nMoves so far: ${history}\nLegal`;
      return spawnSync(process.execPath, [FAKE_AGENT, '-p', prompt], { encoding: 'utf8', env }).stdout;
    };

    assert.equal(reply('e4'), 'MOVE: e5\n');
    assert.equal(reply('e4 e5 Bc4'), 'MOVE: Nc6\n');
    assert.equal(reply('e4 e5 Bc4 Nc6 Qh5'), 'MOVE: Nf6\n');
  });
});

describe('conformance: no agent installed', () => {
  for (const check of NO_AGENT_CHECKS) {
    test(`${check.label}: the line must be whole and on its own`, () => {
      assert.ok(check.passes(result(0, `${NO_AGENT}\nYou are White against Gnomus engine.\n`)));
      assert.equal(check.passes(result(0, `${NO_AGENT}.\n`)), false);
      assert.equal(check.passes(result(1, `${NO_AGENT}\n`)), false);
    });
  }
});

describe('conformance: how long an agent run may take', () => {
  test('an agent run must end promptly when the attempt is stopped at once', () => {
    const capped = find(AGENT_CHECKS, 'output over the cap');
    const line = 'claude did not answer with a legal move (output over 1 MiB); the engine plays instead.\n';

    assert.ok(capped.passes(result(0, line, PROMPT_MS - 1)));
    assert.equal(capped.passes(result(0, line, PROMPT_MS)), false);
  });

  test('the over-cap agent lingers far past the prompt bound, so a port passes only by killing it', () => {
    assert.ok(OVER_CAP_LINGER_MS >= 2 * PROMPT_MS, `${OVER_CAP_LINGER_MS} ms against a ${PROMPT_MS} ms bound`);
  });

  test('the fake agent refuses to linger for a time the gate did not give it', () => {
    /** @type {NodeJS.ProcessEnv} */
    const env = { ...process.env, GNOMUS_FAKE_AGENT: 'output over the cap' };
    delete env.GNOMUS_FAKE_LINGER_MS;

    const run = spawnSync(process.execPath, [FAKE_AGENT], { env, encoding: 'utf8' });

    assert.notEqual(run.status, 0);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /GNOMUS_FAKE_LINGER_MS is not a positive integer/);
  });
});

describe('conformance: how a reply with no legal move is quoted', () => {
  test('the fallback line must be quoted exactly, in UTF-8', () => {
    const quoted = find(AGENT_CHECKS, 'text beyond Latin-1');
    const line = 'claude did not answer with a legal move (\u4e2d\u6587 \u{1f600} no move here); the engine plays ' +
      'instead.\n';

    assert.ok(quoted.passes(result(0, line)));
    assert.equal(quoted.passes(result(0, line.replace('\u4e2d\u6587', '??'))), false);
  });

  test('a long reply must be quoted to its first 120 code points, not 120 bytes or UTF-16 units', () => {
    const cut = /** @type {import('./conformance.mjs').AgentCheck} */ (find(AGENT_CHECKS, 'a long reply'));
    /** @param {number} count */
    const faces = count => '\u{1f600}'.repeat(count);
    /** @param {number} count */
    const quoting = count =>
      result(0, `claude did not answer with a legal move (${faces(count)}); the engine plays instead.\n`);
    const env = { ...process.env, GNOMUS_FAKE_AGENT: cut.behaviour };

    assert.equal(spawnSync(process.execPath, [FAKE_AGENT], { env, encoding: 'utf8' }).stdout, `${faces(150)}\n`);
    assert.ok(cut.passes(quoting(120)));
    assert.equal(cut.passes(quoting(121)), false);
    assert.equal(cut.passes(quoting(119)), false);
    assert.equal(cut.passes(quoting(60)), false, 'a cut at 120 UTF-16 units');
    assert.equal(cut.passes(quoting(30)), false, 'a cut at 120 bytes');
  });
});

describe('conformance: scripted games, the fake agent and a closed stdout', () => {

  test('White at the bottom means the black back rank is printed above the white one', () => {
    const orientation = find(GAME_CHECKS, 'the board has White at the bottom');
    const board = (/** @type {string[]} */ ranks) => result(0, `${ranks.join('\n')}\n`);

    assert.ok(orientation.passes(board(['8  r n b q k b n r', '1  R N B Q K B N R'])));
    assert.equal(orientation.passes(board(['1  R N B Q K B N R', '8  r n b q k b n r'])), false);
  });

  test('an engine move announced in advance fails', () => {
    const announced = find(GAME_CHECKS, 'engine moves are announced');

    assert.ok(announced.passes(result(0, 'Gnomus engine plays Nc3\n')));
    assert.equal(announced.passes(result(0, 'Gnomus engine is thinking...\nGnomus engine plays Nc3\n')), false);
  });

  test('a signed-in agent is never the default opponent', () => {
    const defaults = find(AGENT_CHECKS, 'an empty answer to the opponent question is the engine');

    assert.ok(defaults.passes(result(0, 'You are White against Gnomus engine.')));
    assert.equal(defaults.passes(result(0, 'You are White against Claude Code.\nClaude Code is thinking...')), false);
  });

  test('the home folder is HOME, else USERPROFILE, and the state --agents prints is what counts', () => {
    const relative = /** @type {import('./conformance.mjs').AgentCheck} */ (find(AGENT_CHECKS,
      'a relative HOME counts'));

    assert.deepEqual(relative.homes, { home: 'relative', userProfile: 'signed-in' });
    assert.deepEqual(relative.args, ['--agents']);
    assert.ok(relative.passes(result(0, 'claude installed C:\\npm\\claude.cmd\ncodex missing -\n')));
    assert.equal(relative.passes(result(0, 'claude ready C:\\npm\\claude.cmd\n')), false);
  });

  test('an answer to the opponent question that names no listed opponent must start the engine', () => {
    const number = find(AGENT_CHECKS, 'a number is no answer');

    assert.equal(number.input, '1\nquit\n');
    assert.ok(number.passes(result(0, 'You are Black against Gnomus engine.\nGnomus engine plays e4\n')));
    assert.equal(number.passes(result(0, 'You are Black against Claude Code.\nClaude Code is thinking...\n')), false);
    assert.equal(number.passes(result(USAGE_EXIT, '')), false, 'Go, Rust and C# used to exit 2');
  });

  test('a long line or a byte that is not UTF-8 must not end the game', () => {
    const long = find(GAME_CHECKS, 'a line far longer than any move');
    const invalid = find(GAME_CHECKS, 'a byte that is not UTF-8');

    assert.ok(long.passes(result(0, `${notAMove('x'.repeat(100_000))}Nc3, Na3`)));
    assert.equal(long.passes(result(1, '')), false, 'Go used to stop at 64 KiB');
    assert.ok(invalid.passes(result(0, `${notAMove('\ufffd')}Nc3, Na3`)));
    assert.equal(invalid.passes(result(1, '')), false, 'Rust used to exit 1');
  });

  test('only the run whose agent leaves a child behind is watched for a survivor', () => {
    assert.deepEqual(AGENT_CHECKS.filter(c => c.survivor).map(c => c.behaviour), ['child holding the pipes']);
  });

  test('a closed stdout must be one line on stderr and exit status 1', () => {
    /** @param {number | null} status @param {string} stderr */
    const closed = (status, stderr) => ({ status, stdout: '', stderr, elapsedMs: 0 });

    assert.ok(reportsAClosedStdout(closed(1, 'gnomuschess: writing output: broken pipe\n')));
    assert.equal(reportsAClosedStdout(closed(0, '')), false, 'C++ and C# used to exit 0 with nothing said');
    assert.equal(reportsAClosedStdout(closed(120, 'Exception ignored on flushing sys.stdout:\nOSError\n')), false);
    assert.equal(reportsAClosedStdout(closed(1, 'gnomuschess: writing output: broken pipe\r\n')), false);
  });
});
