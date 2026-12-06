// Agent detection, spawning, prompt and reply parsing (the ports/SPEC.md contract), against a fake machine.
// Never runs a real agent CLI: every agentMove test injects `run`, and process tests run node scripts.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { delimiter, join } from 'node:path';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { Chess, START, uci } from '../src/chess.js';
import { NO_AGENT } from '../src/platform.js';
import {
  AGENTS, MAX_OUTPUT_BYTES, PIPE_GRACE_MS, agentEnv, agentMove, buildPrompt, cleanOutput, detectAgents, killProcessTree,
  parseAgentMove, replay, runAgentProcess, snippet,
} from '../server/agents.js';

/** @typedef {import('../server/agents.js').Machine} Machine */
/** @typedef {import('../server/agents.js').RunAgent} RunAgent */
/** @typedef {import('../server/agents.js').RunOptions} RunOptions */

// Fake machine: binaries on PATH and files under HOME. Paths go through join so the suite also passes on Windows.
const BIN = join('/', 'bin'), HOME = join('/', 'home', 'u');
/**
 * @param {{ bins?: string[], files?: string[], env?: NodeJS.ProcessEnv, platform?: string,
 *   texts?: Record<string, string>, run?: RunAgent }} spec
 * @returns {Partial<Machine>}
 */
const machine = ({
  bins = [], files = [], env = {}, platform = 'linux', texts = {}, run = async () => 'MOVE: e4',
}) => ({
  platform, run, now: () => 0,
  env: { PATH: BIN, HOME, ...env },
  isExec: p => bins.some(b => p === join(BIN, b)),
  exists: p => files.some(f => p === join(HOME, f)),
  readText: p => texts[p] ?? '',
});
const codex = machine({ bins: ['codex'], env: { OPENAI_API_KEY: 'sk-test' } });
/** @type {RunAgent} */
const mustNotRun = () => assert.fail('the agent ran');
/** @param {Promise<unknown>} p @returns {Promise<Error & { status?: number }>} */
const rejection = p => p.then(() => assert.fail('expected a rejection'), e => e);

describe('detectAgents', () => {
  test('reports each agent as missing, installed or ready, and sorts the one we run inside first', () => {
    const list = detectAgents(machine({ bins: ['claude', 'codex'], files: ['.claude.json'],
      env: { CLAUDECODE: '1' } }));
    assert.deepEqual(list.map(a => [a.id, a.status, a.active]),
      [['claude', 'ready', true], ['codex', 'installed', false], ['gemini', 'missing', false]]);
    assert.deepEqual(list.map(a => a.path), [join(BIN, 'claude'), join(BIN, 'codex'), null]);
  });

  test('a non-empty API key env var counts as signed in; an empty one does not', () => {
    /** @param {string} key */
    const status = key =>
      detectAgents(machine({ bins: ['codex'], env: { OPENAI_API_KEY: key } })).find(a => a.id === 'codex')?.status;
    assert.equal(status('sk-x'), 'ready');
    assert.equal(status(''), 'installed');
  });

  test('ignores relative PATH entries, so a CLI in the current folder is never run', () => {
    const env = { PATH: ['.', 'bin'].join(delimiter), HOME };
    const list = detectAgents({ ...machine({}), env, isExec: () => true });
    assert.deepEqual(list.map(a => a.status), ['missing', 'missing', 'missing']);
  });

  test('finds nothing when PATH and HOME are unset', () => {
    const list = detectAgents({ ...machine({}), env: {}, isExec: () => true, exists: () => true });
    assert.deepEqual(list.map(a => a.status), ['missing', 'missing', 'missing']);
  });

  for (const [what, home] of [['unset', undefined], ['empty', ''], ['relative', 'home']]) {
    test(`with the home folder ${what}, a project's .claude/ in the working directory is no sign-in`, () => {
      const env = home === undefined ? { PATH: BIN } : { PATH: BIN, HOME: home };
      const list = detectAgents({ ...machine({ bins: ['claude'] }), env, exists: () => true });
      assert.equal(list.find(a => a.id === 'claude')?.status, 'installed');
    });
  }

  test('uses USERPROFILE for auth files when HOME is unset (Windows)', () => {
    const host = { ...machine({ bins: ['gemini'], files: ['.gemini'] }), env: { PATH: BIN, USERPROFILE: HOME } };
    const list = detectAgents(host);
    assert.equal(list.find(a => a.id === 'gemini')?.status, 'ready');
  });

  test('on Windows tries .exe, .cmd and .bat, in that order, never the bare name; elsewhere only the bare name', () => {
    /** @param {string} platform */
    const tried = platform => {
      const paths = /** @type {string[]} */ ([]);
      detectAgents({ ...machine({ platform }), isExec: p => { paths.push(p); return false; } });
      return paths;
    };
    const claudeNames = ['.exe', '.cmd', '.bat'].map(e => join(BIN, `claude${e}`));
    assert.deepEqual(tried('win32').slice(0, 4), [...claudeNames, join(BIN, 'codex.exe')]);
    assert.deepEqual(tried('linux'), AGENTS.map(a => join(BIN, a.bin)));
  });

  test('on the real computer an executable file on PATH is installed, and a missing one is not', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gc-path-'));
    try {
      const bin = join(dir, process.platform === 'win32' ? 'codex.exe' : 'codex');
      writeFileSync(bin, '', { mode: 0o755 });
      const found = detectAgents({ env: { PATH: dir } });
      assert.deepEqual(found.map(a => [a.id, a.status]),
        [['claude', 'missing'], ['codex', 'installed'], ['gemini', 'missing']]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('on the real computer returns one entry per known agent', () => {
    assert.deepEqual(detectAgents().map(a => a.id).sort(), AGENTS.map(a => a.id).sort());
  });
});

test('the agent table matches ports/SPEC.md: ids, binaries, headless argv, auth markers and inside env', () => {
  const spec = readFileSync(new URL('../ports/SPEC.md', import.meta.url), 'utf8');
  const rows = spec.split('\n').filter(line => /^\| [a-z]+ \| `/.test(line))
    .map(line => line.split('|').slice(1, -1).map(cell => cell.trim()));
  /** @param {string} cell */
  const quoted = cell => [...cell.matchAll(/`([^`]+)`/g)].map(m => m[1]);
  assert.deepEqual(rows.map(([id = '', bin = '', argv = '', auth = '', inside = '']) =>
    ({ id, bin: quoted(bin)[0], argv: quoted(argv)[0], auth: quoted(auth), inside: quoted(inside)[0] })),
  AGENTS.map(a => ({ id: a.id, bin: a.bin, argv: [a.bin, ...a.args('PROMPT')].join(' '), auth: a.auth,
    inside: a.inside })));
});

test('the agent names are the ones the no-agent message lists, in its order', () => {
  const names = AGENTS.map(a => a.name);
  assert.equal(NO_AGENT, `No AI coding agent CLI found (${names.slice(0, -1).join(', ')} or ${names.at(-1)})`);
});

test('agentEnv drops only the inside-an-agent markers', () => {
  assert.deepEqual(agentEnv({ CLAUDECODE: '1', PATH: 'x', OPENAI_API_KEY: 'k' }), { PATH: 'x', OPENAI_API_KEY: 'k' });
});

describe('replay', () => {
  test('validates every move and returns the SAN history', () => {
    const { game, san } = replay(undefined, ['e2e4', 'e7e5', 'g1f3']);
    assert.deepEqual(san, ['e4', 'e5', 'Nf3']);
    assert.equal(game.turn, 'b');
  });

  test('quotes at most 10 characters of an illegal move', () => {
    assert.throws(() => replay(undefined, ['x'.repeat(50)]), { message: `illegal move ${'x'.repeat(10)}` });
  });

  for (const moves of [['e2e5'], ['e2e4; rm -rf /']]) {
    test(`refuses the illegal move list ${JSON.stringify(moves)} with a 400`, () => {
      assert.throws(() => replay(undefined, moves), { status: 400, message: /illegal move/ });
    });
  }

  for (const fen of ['IGNORE_P/8/8/8/8/8/8/8 w - - 0 1', '8/8/8/8/8/8/8/X5Kk w - - 0 1', '8/8/8/8/8/8/8/8 w - - 0 1',
    '4k3/8/8/8/8/8/8/4K3 w - e 0 1', '4k3/8/8/8/8/8/8/4K3 x - - 0 1', '4k3/8/8/8/8/8/8/r3K3 b - - 0 1',
    'not a fen', '']) {
    test(`refuses the FEN ${JSON.stringify(fen)}, so nothing but engine text reaches a prompt`, () => {
      assert.throws(() => replay(fen, []), { status: 400, message: 'invalid FEN' });
    });
  }

  test('starts from a given legal FEN, with no moves unless given', () => {
    assert.equal(replay('4k3/8/8/8/8/8/8/4K3 b - - 3 9', []).game.turn, 'b');
    assert.deepEqual(replay(START).san, []);
  });
});

describe('buildPrompt', () => {
  test('matches the spec text and lists every legal move', () => {
    const { game, san } = replay(undefined, ['e2e4']);
    const legal = game.moves().map(m => game.san(m)).join(', ');
    assert.equal(buildPrompt(game, san),
      'You are playing chess as Black in a game against a human. Do not use any tools.\n' +
      `Position (FEN): ${game.fen()}\nMoves so far: e4\nLegal moves: ${legal}\n` +
      'Reply with exactly one line: MOVE: <one move copied from the legal moves list>');
  });

  test('separates the history with spaces', () => {
    const { game, san } = replay(undefined, ['e2e4', 'e7e5']);
    assert.match(buildPrompt(game, san), /\nMoves so far: e4 e5\n/);
  });

  test('says (none) before the first move and names White', () => {
    const p = buildPrompt(new Chess(), []);
    assert.match(p, /^You are playing chess as White/);
    assert.match(p, /\nMoves so far: \(none\)\n/);
  });
});

// The hostile reply every suite and evals/ share: a title-setting OSC, alternate-screen and clear-screen CSIs, an
// 8-bit CSI, BEL characters and a private-mode CSI inside the move itself.
const HOSTILE_REPLY = '\x1b]0;pwned title\x07 hello \x1b[?1049h\x1b[2J \x9b31m bell\x07 MOVE: \x1b[?25he4';

describe('parseAgentMove', () => {
  const start = new Chess();
  const mate = new Chess('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1');
  /** @type {Array<[string, Chess, string, string | null]>} */
  const cases = [
    ['plain SAN', start, 'MOVE: e4', 'e2e4'],
    ['SAN wrapped in ANSI colour and markdown', start, '\x1b[2mauto mode\x1b[0m\nMOVE: **Nf3**.', 'g1f3'],
    ['UCI in backticks', start, 'MOVE: `d2d4`', 'd2d4'],
    ['an illegal move', start, 'MOVE: e5', null],
    ['no MOVE line', start, "You've hit your weekly limit", null],
    ['a mate without its suffix', mate, 'MOVE: Ra8', 'a1a8'],
    ['a mate with its suffix', mate, 'MOVE: Ra8#', 'a1a8'],
    ['an OSC title sequence before the move', start, '\x1b]0;title\x07MOVE: e4', 'e2e4'],
    ['a move with no space after the colon', start, 'MOVE:e4', 'e2e4'],
    ['dual-check notation', mate, 'MOVE: Ra8++', 'a1a8'],
    ['a promotion in UCI', new Chess('4k3/1P6/8/8/8/8/8/4K3 w - - 0 1'), 'MOVE: b7b8n', 'b7b8n'],
    ['the shared hostile reply', start, HOSTILE_REPLY, 'e2e4'],
    ['a control character before the move', start, 'MOVE:\x07e4', 'e2e4'],
    ['a CSI parameter byte past 9 and ;', start, 'MOVE: \x1b[<0;1;2Me4', 'e2e4'],
    ['castling written with zeros', new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1'), 'MOVE: 0-0', 'e1g1'],
    ['long castling written with zeros', new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1'), 'MOVE: 0-0-0', 'e1c1'],
    ['a no-break space after the colon', start, 'MOVE:\u00a0e4', 'e2e4'],
    ['an ideographic space after the colon', start, 'MOVE:\u3000e4', 'e2e4'],
    ['a no-break space ending the move', start, 'MOVE: e4\u00a0please', 'e2e4'],
    ['a byte order mark, which is no space, inside the move', start, 'MOVE: \ufeffe4', null],
  ];
  for (const [label, game, text, want] of cases) {
    test(`reads ${label}`, () => {
      const m = parseAgentMove(text, game);
      assert.equal(m && uci(m), want);
    });
  }
});

test('cleanOutput removes escape sequences and turns every other control character into a space', () => {
  assert.equal(cleanOutput(HOSTILE_REPLY), ' hello   31m bell  MOVE: e4');
  assert.equal(cleanOutput('tail\x1b[12'), 'tail [12', 'a CSI without its final byte is no CSI');
});

test('snippet of the shared hostile reply', () => assert.equal(snippet(HOSTILE_REPLY), 'hello 31m bell MOVE: e4'));

test('cleanOutput turns every Unicode White_Space character into a space, and nothing else', () => {
  const spaces = '\u00a0\u1680\u2000\u2005\u200a\u2028\u2029\u202f\u205f\u3000';
  assert.equal(cleanOutput(`a${spaces}b`), `a${' '.repeat([...spaces].length)}b`);
  assert.equal(cleanOutput('a\ufeff\u200bb'), 'a\ufeff\u200bb',
    'a byte order mark and a zero-width space are not White_Space');
});

test('snippet collapses a run of mixed Unicode spaces to one space', () => {
  assert.equal(snippet('a\u00a0 \u3000b'), 'a b');
});

test('snippet counts characters, not UTF-16 code units', () => {
  assert.equal([...snippet('\u{1f600}'.repeat(200))].length, 120);
});

test('snippet strips escape sequences and control characters', () => {
  assert.equal(snippet('\x1b]0;title\x07\x1b[31mred\x1b[0m\x07bell\r\nnext'), 'red bell next');
  assert.equal(snippet('a\x9b31mb\x85c'), 'a 31mb c', 'C1 controls, the 8-bit CSI among them, become spaces');
  assert.equal(snippet('done\x1b]0;an unterminated title'), 'done');
});

test('snippet trims the text', () => assert.equal(snippet('  padded  '), 'padded'));

test('snippet cuts the text to 120 characters, or to the length asked for', () => {
  assert.equal(snippet('x'.repeat(200)).length, 120);
  assert.equal(snippet(42, 1), '4');
});

describe('agentMove', () => {
  test('quotes at most 20 characters of an unknown agent id', async () => {
    await assert.rejects(agentMove({ agent: 'y'.repeat(50), moves: [] }, machine({})),
      { status: 503, message: `${'y'.repeat(20)} is not available on this computer` });
  });

  test('runs the agent with an argv array and retries once when the first reply has no legal move', async () => {
    const calls = /** @type {string[][]} */ ([]);
    /** @type {RunAgent} */
    const run = async argv => { calls.push(argv); return calls.length === 1 ? 'thinking...' : 'MOVE: e5'; };
    const r = await agentMove({ agent: 'codex', moves: ['e2e4'] }, { ...codex, run });
    assert.deepEqual(r, { uci: 'e7e5', san: 'e5', agent: 'codex' });
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0]?.slice(0, 2), [join(BIN, 'codex'), 'exec']);
    assert.equal(calls[0]?.length, 3, 'the prompt is one argv element');
  });

  test('after two replies without a legal move, fails with a 502 that quotes a snippet of the output', async () => {
    const limited = { ...codex, run: async () => "You've hit your weekly limit" };
    const err = await rejection(agentMove({ agent: 'codex', moves: [] }, limited));
    assert.equal(err.status, 502);
    assert.match(err.message, /did not answer with a legal move \(You've hit your weekly limit\)/);
  });

  test('tries exactly twice', async () => {
    let calls = 0;
    await rejection(agentMove({ agent: 'codex', moves: [] }, { ...codex, run: async () => { calls++; return 'no'; } }));
    assert.equal(calls, 2);
  });

  for (const agent of ['gemini', 'nope']) {
    test(`an agent that is not installed or not known (${agent}) is a 503`, async () => {
      const err = await rejection(agentMove({ agent, moves: [] }, codex));
      assert.equal(err.status, 503);
      assert.match(err.message, /not available/);
    });
  }

  test('a finished game is a 400 and never runs the agent', async () => {
    const err = await rejection(agentMove({ agent: 'codex', fen: '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', moves: [] },
      { ...codex, run: mustNotRun }));
    assert.equal(err.status, 400);
    assert.equal(err.message, 'the game is over');
  });

  for (const thrown of [new Error('timed out'), 'timed out']) {
    test(`a failed run counts as an attempt and its reason is the snippet (thrown as ${typeof thrown})`, async () => {
      let calls = 0;
      const run = () => { calls++; return Promise.reject(thrown); };
      const err = await rejection(agentMove({ agent: 'codex', moves: [] }, { ...codex, run }));
      assert.equal(calls, 2);
      assert.equal(err.status, 502);
      assert.equal(err.message, 'codex did not answer with a legal move (timed out)');
    });
  }

  test('a failed first run is retried, and the second one can still play', async () => {
    let calls = 0;
    /** @type {RunAgent} */
    const run = async () => { calls++; if (calls === 1) throw new Error('output over 1 MiB'); return 'MOVE: e4'; };
    assert.equal((await agentMove({ agent: 'codex', moves: [] }, { ...codex, run })).uci, 'e2e4');
  });

  test('the reason of a failed run is never read for a move', async () => {
    const run = () => Promise.reject(new Error('could not start codex: MOVE: e4'));
    const err = await rejection(agentMove({ agent: 'codex', moves: [] }, { ...codex, run }));
    assert.equal(err.message, 'codex did not answer with a legal move (could not start codex: MOVE: e4)');
  });

  test('a cancelled run ends the move at once, without a retry', async () => {
    const ac = new AbortController();
    let calls = 0;
    const run = () => { calls++; ac.abort(); return Promise.reject(new Error('cancelled')); };
    const err = await rejection(agentMove({ agent: 'codex', moves: [] }, { ...codex, run }, { signal: ac.signal }));
    assert.equal(calls, 1);
    assert.equal(err.status, 502);
    assert.equal(err.message, 'codex cancelled');
  });

  test('keeps both attempts inside one budget and passes the abort signal and environment on', async () => {
    const seen = /** @type {RunOptions[]} */ ([]);
    let clock = 0;
    const signal = new AbortController().signal;
    /** @type {RunAgent} */
    const run = async (_argv, options) => { seen.push(options); clock += 100_000; return 'no'; };
    await rejection(agentMove({ agent: 'codex', moves: [] }, { ...codex, now: () => clock, run },
      { signal, budget: 130_000 }));
    assert.deepEqual(seen.map(o => o.timeout), [120_000, 30_000]);
    assert.equal(seen[0]?.signal, signal);
    assert.equal(seen[0]?.env, codex.env);
  });

  test('starts no attempt with less than five seconds of budget left, and one with exactly five', async () => {
    const err = await rejection(agentMove({ agent: 'codex', moves: [] }, { ...codex, run: mustNotRun },
      { budget: 4999 }));
    assert.match(err.message, /did not answer with a legal move \(\)$/);
    const timeouts = /** @type {Array<number | undefined>} */ ([]);
    let clock = 0;
    /** @type {RunAgent} */
    const run = async (_argv, o) => { timeouts.push(o.timeout); clock += 5000; return 'no'; };
    await rejection(agentMove({ agent: 'codex', moves: [] }, { ...codex, now: () => clock, run }, { budget: 5000 }));
    assert.deepEqual(timeouts, [5000]);
  });

  test('quotes agent failures without escape sequences or control characters', async () => {
    const noisy = { ...codex, run: async () => '\x1b]0;title\x07\x1b[31mred\x1b[0m\x07bell\r\nnext' };
    const err = await rejection(agentMove({ agent: 'codex', moves: [] }, noisy));
    assert.match(err.message, /\(red bell next\)$/);
  });
});

// npm puts CLIs on Windows as .cmd shims. Node cannot run them without cmd.exe, and cmd.exe would mangle the
// multi-line prompt (and read < > as redirection), so the shim's JavaScript target is run with node instead.
const SHIM = '@ECHO off\r\nSET dp0=%~dp0\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n';

describe('Windows npm shims', () => {
  test('a .cmd shim is found and run as node <target> with no shell', async () => {
    const shim = join(BIN, 'codex.cmd'), calls = /** @type {string[][]} */ ([]);
    const win = machine({ platform: 'win32', bins: ['codex.cmd', 'node.exe'], env: { OPENAI_API_KEY: 'k' },
      texts: { [shim]: SHIM }, run: async argv => { calls.push(argv); return 'MOVE: e4'; } });
    assert.equal(detectAgents(win).find(a => a.id === 'codex')?.path, shim);
    assert.equal((await agentMove({ agent: 'codex', moves: [] }, win)).uci, 'e2e4');
    assert.deepEqual(calls[0]?.slice(0, 3),
      [join(BIN, 'node.exe'), join(BIN, 'node_modules\\@openai\\codex\\bin\\codex.js'), 'exec']);
  });

  test('the real shim file is read from disk and run with the node.exe found on PATH', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gc-shim-'));
    try {
      const shim = join(dir, 'codex.cmd'), node = join(dir, 'node.exe'), calls = /** @type {string[][]} */ ([]);
      writeFileSync(shim, SHIM);
      /** @type {RunAgent} */
      const run = async argv => { calls.push(argv); return 'MOVE: e4'; };
      await agentMove({ agent: 'codex', moves: [] }, { platform: 'win32', env: { PATH: dir, OPENAI_API_KEY: 'k' },
        isExec: p => p === shim || p === node, run });
      const target = join(dir, 'node_modules\\@openai\\codex\\bin\\codex.js');
      assert.deepEqual(calls[0]?.slice(0, 2), [node, target]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an .mjs shim target is run the same way', async () => {
    const shim = join(BIN, 'gemini.cmd'), calls = /** @type {string[][]} */ ([]);
    const text = '@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\@google\\gemini-cli\\dist\\index.mjs" %*\r\n';
    const win = machine({ platform: 'win32', bins: ['gemini.cmd', 'node.exe'], env: { GEMINI_API_KEY: 'k' },
      texts: { [shim]: text },
      run: async argv => { calls.push(argv); return 'MOVE: e4'; } });
    await agentMove({ agent: 'gemini', moves: [] }, win);
    const target = join(BIN, 'node_modules\\@google\\gemini-cli\\dist\\index.mjs');
    assert.deepEqual(calls[0]?.slice(0, 4), [join(BIN, 'node.exe'), target, '-p', calls[0]?.[3]]);
  });

  test('a binary in a folder whose name merely contains .cmd is run directly', async () => {
    const dir = join('/', 'tools.cmd', 'bin'), calls = /** @type {string[][]} */ ([]);
    const host = { ...machine({}), env: { PATH: dir, HOME, OPENAI_API_KEY: 'k' }, isExec: (/** @type {string} */ p) =>
      p === join(dir, 'codex'),
      run: /** @type {RunAgent} */ (async argv => { calls.push(argv); return 'MOVE: e4'; }) };
    await agentMove({ agent: 'codex', moves: [] }, host);
    assert.equal(calls[0]?.[0], join(dir, 'codex'));
  });

  test('the node that runs a shim comes from the first absolute PATH entry that has one', async () => {
    const tools = join('/', 'tools'), shim = join(BIN, 'codex.cmd'), calls = /** @type {string[][]} */ ([]);
    const nodes = [join('tools', 'node.exe'), join(tools, 'node.exe')];
    const win = { ...machine({ platform: 'win32', texts: { [shim]: SHIM },
      run: async argv => { calls.push(argv); return 'MOVE: e4'; } }),
    env: { PATH: ['tools', BIN, tools].join(delimiter), HOME, OPENAI_API_KEY: 'k' },
    isExec: (/** @type {string} */ p) => p === shim || nodes.includes(p) };
    await agentMove({ agent: 'codex', moves: [] }, win);
    assert.equal(calls[0]?.[0], join(tools, 'node.exe'));
  });

  for (const [what, bins] of /** @type {const} */ ([
    ['no node at all', ['codex.cmd']],
    ['only a node.cmd, which would bring cmd.exe back,', ['codex.cmd', 'node.cmd']],
  ])) {
    test(`a shim with ${what} on PATH is refused with a 503 and never run`, async () => {
      const shim = join(BIN, 'codex.cmd');
      const win = machine({ platform: 'win32', bins: [...bins], env: { OPENAI_API_KEY: 'k' }, texts: { [shim]: SHIM },
        run: mustNotRun });
      const err = await rejection(agentMove({ agent: 'codex', moves: [] }, win));
      assert.equal(err.status, 503);
      assert.equal(err.message, 'node is not on PATH, so the npm shim cannot run');
    });
  }

  test('a batch file that is not an npm shim is refused with a 503, never run through cmd.exe', async () => {
    const bat = join(BIN, 'codex.bat');
    const win = machine({ platform: 'win32', bins: ['codex.bat'], env: { OPENAI_API_KEY: 'k' },
      texts: { [bat]: 'echo hi' }, run: mustNotRun });
    const err = await rejection(agentMove({ agent: 'codex', moves: [] }, win));
    assert.equal(err.status, 503);
    assert.equal(err.message,
      "codex.bat is a batch file gnomus chess cannot run safely; install the CLI's native binary");
  });

  test('a shim that cannot be read is refused like any other batch file', async () => {
    const win = { ...machine({ platform: 'win32', bins: ['codex.cmd'], env: { OPENAI_API_KEY: 'k' }, run: mustNotRun }),
      readText: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); } };
    const err = await rejection(agentMove({ agent: 'codex', moves: [] }, win));
    assert.equal(err.status, 503);
    assert.match(err.message, /^codex\.cmd is a batch file/);
  });
});

describe('killProcessTree', () => {
  /** @param {string} code */
  const errorWith = code => Object.assign(new Error(`kill ${code}`), { code });
  /** @param {string} code @returns {(pid: number, signal: string) => never} */
  const failingWith = code => () => { throw errorWith(code); };

  /**
   * A taskkill that records where it was run from and with what, then ends with outcome.
   * @param {Error | null} outcome @param {unknown[][]} calls
   */
  const taskkill = (outcome, calls) => /** @type {any} */ ((
    /** @type {string} */ file, /** @type {string[]} */ args, /** @type {object} */ _options,
    /** @type {(e: Error | null) => void} */ done,
  ) => {
    calls.push([file, args]);
    done(outcome);
  });

  test('on Windows runs taskkill from System32 over the whole tree, and nothing else when it succeeds', async () => {
    const calls = /** @type {unknown[][]} */ ([]);
    await killProcessTree(42, { platform: 'win32', systemRoot: 'D:\\Win', runFile: taskkill(null, calls),
      sendSignal: () => assert.fail('taskkill already killed the tree') });
    assert.deepEqual(calls, [['D:\\Win\\System32\\taskkill.exe', ['/T', '/F', '/PID', '42']]]);
  });

  test('on Windows a SystemRoot that is not absolute counts as C:\\Windows', async () => {
    const calls = /** @type {unknown[][]} */ ([]);
    for (const systemRoot of ['', 'Windows', 'System32\\..', '\\Windows', 'D:Windows']) {
      await killProcessTree(1, { platform: 'win32', systemRoot, runFile: taskkill(null, calls) });
    }
    assert.deepEqual(new Set(calls.map(([file]) => file)), new Set(['C:\\Windows\\System32\\taskkill.exe']));
  });

  test('on Windows takes SystemRoot from the environment, a UNC share included, or C:\\Windows when unset',
    async () => {
      const saved = process.env.SystemRoot, calls = /** @type {unknown[][]} */ ([]);
      try {
        process.env.SystemRoot = '\\\\host\\share\\Win';
        await killProcessTree(1, { platform: 'win32', runFile: taskkill(null, calls) });
        delete process.env.SystemRoot;
        await killProcessTree(1, { platform: 'win32', runFile: taskkill(null, calls) });
      } finally {
        if (saved === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = saved;
      }
      assert.deepEqual(calls.map(([file]) => file),
        ['\\\\host\\share\\Win\\System32\\taskkill.exe', 'C:\\Windows\\System32\\taskkill.exe']);
    });

  test('on Windows kills the agent itself when taskkill fails, and reports the failure', async () => {
    const sent = /** @type {Array<[number, string]>} */ ([]), notFound = new Error('spawn taskkill.exe ENOENT');
    await assert.rejects(killProcessTree(42, { platform: 'win32', runFile: taskkill(notFound, []),
      sendSignal: (pid, signal) => { sent.push([pid, signal]); } }), notFound);
    assert.deepEqual(sent, [[42, 'SIGKILL']]);
  });

  test('on Windows a failed taskkill is no error when the agent has already exited', async () => {
    await assert.doesNotReject(killProcessTree(42, { platform: 'win32', runFile: taskkill(new Error('exit 128'), []),
      sendSignal: failingWith('ESRCH') }));
  });

  test('on Windows an agent that can be neither taskkilled nor killed reports why it could not be killed', async () => {
    await assert.rejects(killProcessTree(42, { platform: 'win32', runFile: taskkill(new Error('exit 1'), []),
      sendSignal: failingWith('EPERM') }), { code: 'EPERM' });
  });

  // Long enough for any OS to report a killed process's exit.
  const EXIT_WAIT_MS = 5000;

  test('on Windows a real agent is gone even when taskkill cannot start', async () => {
    const agent = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const exited = new Promise(resolve => { agent.once('exit', () => resolve(true)); });
    const emptyRoot = mkdtempSync(join(tmpdir(), 'no-taskkill-'));
    try {
      const pid = /** @type {number} */ (agent.pid);
      await assert.rejects(killProcessTree(pid, { platform: 'win32', systemRoot: emptyRoot }));
      assert.equal(await Promise.race([exited, delay(EXIT_WAIT_MS, false, { ref: false })]), true);
    } finally {
      agent.kill();
      rmSync(emptyRoot, { recursive: true });
    }
  });

  test('on POSIX sends SIGKILL to the process group', async () => {
    const sent = /** @type {Array<[number, string]>} */ ([]);
    await killProcessTree(42, { platform: 'linux', sendSignal: (pid, signal) => { sent.push([pid, signal]); } });
    assert.deepEqual(sent, [[-42, 'SIGKILL']]);
  });

  test('on POSIX a group that has already exited is not an error', async () => {
    await assert.doesNotReject(killProcessTree(42, { platform: 'linux', sendSignal: failingWith('ESRCH') }));
  });

  test('on POSIX any other failure to signal the group is reported', async () => {
    await assert.rejects(killProcessTree(42, { platform: 'linux', sendSignal: failingWith('EPERM') }),
      { code: 'EPERM' });
  });
});

describe('runAgentProcess', () => {
  /** @param {string} script @param {Parameters<typeof runAgentProcess>[1]} [options] */
  const runNode = (script, options) => runAgentProcess([process.execPath, '-e', script], options);
  /** @param {number} pid */
  const alive = pid => {
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    if (process.platform === 'win32') return true;
    // A zombie has already died: only the wait of its new parent (init, or a container's PID 1) is missing.
    try {
      return !execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim().startsWith('Z');
    } catch {
      return false;
    }
  };
  /** A kill is delivered asynchronously: whether pid is gone within a few seconds. @param {number} pid */
  const goneSoon = async pid => {
    for (const end = Date.now() + 5000; alive(pid) && Date.now() < end;) await delay(50);
    return !alive(pid);
  };
  // A child of the CLI that a plain kill would miss: on Windows a Node child dies with its parent through
  // libuv's job object unless detached; on POSIX it survives a SIGKILL of the parent unless the group is killed.
  const GRANDCHILD = "require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)']," +
    "{stdio:'inherit',detached:process.platform==='win32'})";

  test('runs in a fresh empty folder, without the inside-an-agent markers, and removes the folder', async () => {
    const script = "const fs=require('fs');console.log(JSON.stringify({cwd:process.cwd(),files:fs.readdirSync('.')," +
      'inside:process.env.CLAUDECODE||null,keep:process.env.GC_KEEP}))';
    const out = JSON.parse(await runNode(script, { env: { ...process.env, CLAUDECODE: '1', GC_KEEP: 'yes' } }));
    assert.notEqual(out.cwd, process.cwd());
    assert.deepEqual(out.files, []);
    assert.equal(out.inside, null);
    assert.equal(out.keep, 'yes', 'the rest of the environment (API keys, PATH) is kept');
    assert.equal(existsSync(out.cwd), false, 'the folder is removed afterwards');
  });

  test('gives stdout then stderr, never interleaved, with stdin already at end of file', async () => {
    const out = await runNode("process.stderr.write('E');process.stdout.write('O');" +
      "process.stdin.on('end',()=>process.stdout.write('|eof')).resume()");
    assert.equal(out, 'O|eofE');
  });

  test('an agent that exits with an error status still has its output read', async () => {
    assert.equal(await runNode("process.stdout.write('MOVE: e4');process.exit(3)"), 'MOVE: e4');
    assert.equal(await runNode("process.stderr.write('Invalid API key');process.exit(1)"), 'Invalid API key');
  });

  test('a run that succeeds without printing anything returns an empty answer', async () => {
    assert.equal(await runNode('0'), '');
  });

  test('a run folder that cannot be removed costs nothing: the answer stands', async () => {
    const removeDir = () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); };
    assert.equal(await runAgentProcess([process.execPath, '-e', "console.log('MOVE: e4')"], { removeDir }),
      'MOVE: e4\n');
  });

  test('an agent killed by a signal from outside has exited, so its output is read', async () => {
    /** @type {any} */
    const spawnAgent = () => {
      const child = Object.assign(new EventEmitter(),
        { pid: undefined, stdout: new PassThrough(), stderr: new PassThrough() });
      setImmediate(() => {
        child.stdout.write('half');
        child.emit('exit', null, 'SIGTERM');
        child.emit('close', null, 'SIGTERM');
      });
      return child;
    };
    assert.equal(await runAgentProcess([join(BIN, 'fake-agent')], { spawnAgent }), 'half');
  });

  test('a binary that cannot start rejects with its file name and the system message', async () => {
    await assert.rejects(runAgentProcess([join(BIN, 'no-such-agent')]),
      { message: /^could not start no-such-agent: .*ENOENT/ });
  });

  test('an already aborted signal starts nothing', async () => {
    await assert.rejects(runAgentProcess([join(BIN, 'no-such-agent')], { signal: AbortSignal.abort() }),
      { message: 'cancelled' });
  });

  test('aborting before the process has started is a cancel, not a spawn error', async () => {
    const ac = new AbortController();
    const run = runAgentProcess([join(BIN, 'no-such-agent')], { signal: ac.signal });
    ac.abort();
    await assert.rejects(run, { message: 'cancelled' });
  });

  test('aborting a running agent rejects as cancelled', async () => {
    const ac = new AbortController();
    const run = runNode('setInterval(()=>{},1000)', { signal: ac.signal });
    ac.abort();
    await assert.rejects(run, { message: 'cancelled' });
  });

  test('a cancel is reported as such, whatever the agent had written to stderr', async () => {
    const ac = new AbortController();
    /** @type {any} */
    const spawnAgent = () => {
      const child = Object.assign(new EventEmitter(),
        { pid: undefined, stdout: new PassThrough(), stderr: new PassThrough() });
      child.stderr.on('data', () => ac.abort());
      setImmediate(() => child.stderr.write('working'));
      return child;
    };
    await assert.rejects(runAgentProcess([join(BIN, 'fake-agent')], { spawnAgent, signal: ac.signal }),
      { message: 'cancelled' });
  });

  test('a timeout kills the agent and its children and discards what it printed', { timeout: 20_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gc-timeout-')), pidFile = join(dir, 'pid');
    const script = `require('fs').writeFileSync(${JSON.stringify(pidFile)},String(${GRANDCHILD}.pid));` +
      "console.log('MOVE: e4');setInterval(()=>{},1000)";
    try {
      await assert.rejects(runNode(script, { timeout: 1500 }), { message: 'timed out' });
      const pid = Number(readFileSync(pidFile, 'utf8'));
      try {
        assert.ok(pid > 0, `grandchild pid ${pid}`);
        assert.equal(await goneSoon(pid), true);
      } finally {
        if (alive(pid)) process.kill(pid);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the output cap applies to each stream on its own', { timeout: 20_000 }, async () => {
    const out = await runNode('process.stdout.write(Buffer.alloc(700000,120));' +
      'process.stderr.write(Buffer.alloc(700000,121))');
    assert.equal(out.length, 1_400_000);
  });

  test('exactly the cap is kept; one byte more fails the run', { timeout: 20_000 }, async () => {
    const write = (/** @type {number} */ bytes) => runNode(`process.stdout.write(Buffer.alloc(${bytes},120))`);
    assert.equal((await write(MAX_OUTPUT_BYTES)).length, MAX_OUTPUT_BYTES);
    await assert.rejects(write(MAX_OUTPUT_BYTES + 1), { message: 'output over 1 MiB' });
  });

  test('runaway output stops the agent at once and fails the run', { timeout: 20_000 }, async () => {
    // The run's own timeout is far beyond the test's, so only the cap can settle it in time.
    const runaway = 'const b=Buffer.alloc(65536,120);(function w(){process.stdout.write(b,w)})()';
    await assert.rejects(runNode(runaway, { timeout: 600_000 }), { message: 'output over 1 MiB' });
  });

  // A CLI that has exited while something it started still holds the output pipes, so 'close' never comes.
  const exitedCli = () =>
    Object.assign(new EventEmitter(), { pid: 4242, stdout: new PassThrough(), stderr: new PassThrough() });

  for (const [platform, killed, why] of /** @type {const} */ ([
    ['win32', [], 'Windows may already have given the PID to another program'],
    ['linux', [4242], 'the process group lives on while a member holds the pipes'],
  ])) {
    const kill = killed.length ? 'kills the group' : 'kills nothing by PID';
    test(`on ${platform} the grace after exit settles the run and ${kill}`, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const child = exitedCli(), kills = /** @type {number[]} */ ([]);
      /** @type {any} */
      const spawnAgent = () => child;
      const killTree = async (/** @type {number} */ pid) => { kills.push(pid); };
      const run = runAgentProcess([join(BIN, 'fake-agent')], { platform, spawnAgent, killTree });
      child.stdout.write('MOVE: e4');
      await new Promise(setImmediate);
      child.emit('exit', 0, null);
      t.mock.timers.tick(PIPE_GRACE_MS);
      assert.equal(await run, 'MOVE: e4');
      assert.deepEqual(kills, killed, why);
      assert.equal(child.stdout.destroyed && child.stderr.destroyed, true, 'our ends of the pipes are released');
    });
  }

  test('an agent that exits just before the deadline keeps its answer through the grace period', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const child = exitedCli(), timeout = 1500, exitAt = 1000;
    /** @type {any} */
    const spawnAgent = () => child;
    const run = runAgentProcess([join(BIN, 'fake-agent')], { timeout, platform: 'linux', spawnAgent,
      killTree: async () => {} });
    child.stdout.write('MOVE: e4');
    await new Promise(setImmediate);
    t.mock.timers.tick(exitAt);
    child.emit('exit', 0, null);
    t.mock.timers.tick(PIPE_GRACE_MS);
    assert.equal(await run, 'MOVE: e4');
  });

  test('a kill that fails for a reason other than the tree being gone rejects the run with that error', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    /** @type {any} */
    const spawnAgent = exitedCli;
    const eperm = Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    const killTree = () => Promise.reject(eperm);
    const run = runAgentProcess([join(BIN, 'fake-agent')], { timeout: 100, spawnAgent, killTree });
    t.mock.timers.tick(100);
    await assert.rejects(run, eperm);
  });

  test('a CLI that exits while a child of its own holds the output open is settled after a short grace',
    { timeout: 20_000 }, async () => {
    // The run's own timeout is far beyond the test's, so only the grace can settle it in time.
    const out = await runNode(`console.log(${GRANDCHILD}.pid);process.exit(0)`, { timeout: 600_000 });
    const pid = Number(out.trim());
    try {
      assert.ok(pid > 0, out);
      // POSIX: the grace kill reaches the whole group. Windows: see killProcessTree on detached orphans.
      if (process.platform !== 'win32') assert.equal(await goneSoon(pid), true);
    } finally {
      if (alive(pid)) process.kill(pid);
    }
  });
});
