// Detects AI coding agent CLIs the user is signed in to and asks one for a chess move.
// The contract (agent table, prompt, parsing) is shared with every port: see ports/SPEC.md.
import { execFile, spawn } from 'node:child_process';
import { accessSync, existsSync, mkdtempSync, readFileSync, rmSync, constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, win32 } from 'node:path';
import { Chess, START, uci, validFen } from '../src/chess.js';

/** @typedef {import('../src/chess.js').Move} Move */
/**
 * @typedef {{ id: string, name: string, bin: string, args: (prompt: string) => string[], auth: string[],
 *   inside?: string }} Agent
 */
/**
 * @typedef {{ id: string, name: string, path: string | null, status: 'ready' | 'installed' | 'missing',
 *   active: boolean }} DetectedAgent
 */
/** @typedef {{ timeout?: number, signal?: AbortSignal | undefined, env?: NodeJS.ProcessEnv }} RunOptions */
/** @typedef {(argv: string[], options: RunOptions) => Promise<string>} RunAgent */
/**
 * @typedef {import('node:child_process').ChildProcessByStdio<null, import('node:stream').Readable,
 *   import('node:stream').Readable>} AgentProcess
 */
/**
 * @typedef {(file: string, args: string[],
 *   options: import('node:child_process').SpawnOptionsWithStdioTuple<'ignore', 'pipe', 'pipe'>,
 * ) => AgentProcess} SpawnAgent
 */
/** @typedef {(pid: number) => Promise<void>} KillTree */
/**
 * Everything agent detection and a move need from the computer, so tests can fake all of it.
 * @typedef {{ platform: string, readText: (path: string) => string, env: NodeJS.ProcessEnv,
 *   isExec: (path: string) => boolean, exists: (path: string) => boolean, run: RunAgent, now: () => number }} Machine
 */

/** @type {Agent[]} */
export const AGENTS = [
  { id: 'claude', name: 'Claude Code', bin: 'claude', args: p => ['-p', p, '--output-format', 'text'],
    auth: ['ANTHROPIC_API_KEY', '~/.claude.json', '~/.claude'], inside: 'CLAUDECODE' },
  { id: 'codex', name: 'Codex CLI', bin: 'codex', args: p => ['exec', p],
    auth: ['OPENAI_API_KEY', '~/.codex/auth.json'] },
  { id: 'gemini', name: 'Gemini CLI', bin: 'gemini', args: p => ['-p', p], auth: ['GEMINI_API_KEY', '~/.gemini'] },
];

// The whole budget for one move, both attempts included. It stays below the browser's 150 s abort
// (src/agentClient.js), so the bridge is never still busy after the page has given up.
export const MOVE_BUDGET_MS = 140_000;
const ATTEMPT_MS = 120_000;
const ATTEMPTS = 2;
// A retry with less time than this left would only be cut off mid-answer.
const MIN_ATTEMPT_MS = 5000;
// Output beyond this, on stdout or on stderr, is a runaway CLI, not a chess move.
export const MAX_OUTPUT_BYTES = 1 << 20;
// How long a CLI that has exited may leave a child of its own holding the output pipes.
export const PIPE_GRACE_MS = 2000;
// How much of agent output a failure quotes (ports/SPEC.md), and of the request fields an error names.
const SNIPPET_CHARS = 120;
const ILLEGAL_MOVE_CHARS = 10;
const AGENT_ID_CHARS = 20;

// The child gets the user's environment (API keys, PATH, HOME) minus the "running inside an agent"
// markers, so a run started from inside an agent CLI is a clean session of its own.
/** @param {NodeJS.ProcessEnv} env */
export function agentEnv(env) {
  const out = { ...env };
  for (const a of AGENTS) if (a.inside) delete out[a.inside];
  return out;
}

const WINDOWS_ROOT = 'C:\\Windows';
// A drive and a root, or a UNC share. Node's win32.isAbsolute also takes "\Windows", which is relative to the
// current drive.
const WINDOWS_ABSOLUTE = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i;

/**
 * taskkill from the system folder, never from PATH. A SystemRoot that is unset or not absolute counts as C:\Windows,
 * so a taskkill.exe in the working directory never runs (ports/SPEC.md).
 * @param {string | undefined} systemRoot
 */
const taskkillPath = systemRoot =>
  win32.join(systemRoot && WINDOWS_ABSOLUTE.test(systemRoot) ? systemRoot : WINDOWS_ROOT, 'System32', 'taskkill.exe');

/**
 * Sends SIGKILL to target, a PID or a negated process group ID. False when it has already exited.
 * @param {(target: number, signal: string) => void} sendSignal @param {number} target
 */
function killUnlessGone(sendSignal, target) {
  try {
    sendSignal(target, 'SIGKILL');
    return true;
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ESRCH') return false;
    throw e;
  }
}

/**
 * Kills a process and everything it started. CLIs relaunch themselves (a node wrapper starting a native
 * binary, a CLI re-spawning with new flags), and killing only the direct child leaves the model run going.
 * taskkill /T follows parent links, so on Windows it cannot reach a detached process whose parent has already
 * exited (Node has no job objects); a POSIX process group has no such gap. When taskkill fails while the process
 * is still running, the process itself is killed and the taskkill failure is reported.
 * @param {number} pid
 * @param {{ platform?: string, systemRoot?: string, runFile?: typeof execFile,
 *   sendSignal?: (target: number, signal: string) => void }} [os]
 */
export async function killProcessTree(pid, {
  platform = process.platform, systemRoot = process.env.SystemRoot, runFile = execFile,
  sendSignal = process.kill.bind(process),
} = {}) {
  if (platform !== 'win32') {
    killUnlessGone(sendSignal, -pid);
    return;
  }
  const failure = await /** @type {Promise<Error | null>} */ (new Promise(done => {
    runFile(taskkillPath(systemRoot), ['/T', '/F', '/PID', String(pid)], { windowsHide: true }, done);
  }));
  // taskkill also fails when the tree has already exited, and then there is nothing left to kill.
  if (failure && killUnlessGone(sendSignal, pid)) throw failure;
}

/**
 * Collects a child's stdout and stderr separately, up to MAX_OUTPUT_BYTES from each, and decodes them once at the
 * end so a character split across chunks survives.
 * @param {AgentProcess} child @param {() => void} onOverflow called when either stream passes the cap
 */
function collectOutput(child, onOverflow) {
  const chunks = { stdout: /** @type {Buffer[]} */ ([]), stderr: /** @type {Buffer[]} */ ([]) };
  for (const name of /** @type {const} */ (['stdout', 'stderr'])) {
    let bytes = 0;
    child[name].on('data', /** @param {Buffer} chunk */ chunk => {
      const room = MAX_OUTPUT_BYTES - bytes;
      chunks[name].push(chunk.subarray(0, room));
      bytes += Math.min(room, chunk.length);
      if (chunk.length > room) onOverflow();
    });
  }
  return () => Buffer.concat(chunks.stdout).toString('utf8') + Buffer.concat(chunks.stderr).toString('utf8');
}

// Why a run failed (ports/SPEC.md). A failed run keeps none of its output.
const CANCELLED = 'cancelled';
const TIMED_OUT = 'timed out';
const OUTPUT_OVER_CAP = 'output over 1 MiB';

/** @typedef {(path: string, options: import('node:fs').RmOptions) => void} RemoveDir */

/** @param {string} dir @param {RemoveDir} remove */
function removeRunDirectory(dir, remove) {
  try {
    remove(dir, { recursive: true, force: true });
  } catch {
    // A process that outlived the kill may still hold it; the OS temp cleaner gets it later.
  }
}

/**
 * Runs an agent CLI and resolves with stdout followed by stderr once it exits, whatever its exit status. Each run
 * starts in a new empty directory: the CLI finds no project files (CLAUDE.md, AGENTS.md, source) to load or read,
 * whatever folder the bridge was started from. A run that cannot start, times out, passes the output cap or is
 * cancelled rejects with the reason, after the whole process tree has been killed; one whose kill failed rejects
 * with that failure.
 * @param {string[]} argv
 * @param {RunOptions & {
 *   platform?: string, spawnAgent?: SpawnAgent, killTree?: KillTree, removeDir?: RemoveDir,
 * }} [options]
 * @returns {Promise<string>}
 */
export function runAgentProcess(argv, {
  timeout = ATTEMPT_MS, signal, env = process.env, platform = process.platform, spawnAgent = spawn,
  killTree = pid => killProcessTree(pid, { platform }), removeDir = rmSync,
} = {}) {
  if (signal?.aborted) return Promise.reject(new Error(CANCELLED));
  const [file, ...args] = argv;
  const cwd = mkdtempSync(join(tmpdir(), 'gnomus-agent-'));
  // POSIX: a new process group, so the kill reaches grandchildren. Windows: taskkill /T walks the tree.
  const child = spawnAgent(file, args, {
    cwd, env: agentEnv(env), stdio: ['ignore', 'pipe', 'pipe'], detached: platform !== 'win32', windowsHide: true,
  });
  let exited = false;
  // Node closes the child's handle before 'exit', after which Windows may give its PID to another program.
  // A POSIX group ID cannot be reused while a member still holds the pipes, so the group kill stays safe.
  const stop = async () => {
    if (child.pid !== undefined && !(exited && platform === 'win32')) await killTree(child.pid);
  };
  return new Promise((resolve, reject) => {
    /** @type {NodeJS.Timeout | undefined} */
    let grace;
    let settled = false;
    /** @param {string | null} failure why the run failed, or null when the agent exited @param {boolean} [kill] */
    const finish = async (failure, kill = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener('abort', cancel);
      const killFailure = kill ? await stop().then(() => null, (/** @type {Error} */ e) => e) : null;
      const output = readOutput();
      child.stdout.destroy();
      child.stderr.destroy();
      removeRunDirectory(cwd, removeDir);
      if (killFailure) reject(killFailure);
      else if (failure) reject(new Error(failure));
      else resolve(output);
    };
    const readOutput = collectOutput(child, () => { void finish(OUTPUT_OVER_CAP, true); });
    const cancel = () => { void finish(CANCELLED, true); };
    const timer = setTimeout(() => { void finish(TIMED_OUT, true); }, timeout);
    signal?.addEventListener('abort', cancel, { once: true });
    child.on('error', e => { void finish(`could not start ${basename(file)}: ${e.message}`); });
    // The deadline is for an agent still thinking: one that has exited gets the whole grace, even past it.
    child.on('exit', () => {
      exited = true;
      clearTimeout(timer);
      grace = setTimeout(() => { void finish(null, true); }, PIPE_GRACE_MS);
    });
    child.on('close', () => { void finish(null); });
  });
}

/** @type {Machine} */
const host = {
  platform: process.platform,
  readText: p => readFileSync(p, 'utf8'),
  env: process.env,
  isExec: p => { try { accessSync(p, constants.X_OK); return true; } catch { return false; } },
  exists: existsSync,
  run: runAgentProcess,
  now: Date.now,
};

/**
 * The first executable named one of names in an absolute PATH entry, or null. Relative entries are skipped, so a
 * program dropped in the current folder is never picked up.
 * @param {NodeJS.ProcessEnv} env @param {string[]} names @param {(path: string) => boolean} isExec
 */
function findOnPath(env, names, isExec) {
  const dirs = (env.PATH || '').split(delimiter).filter(d => d && isAbsolute(d));
  return dirs.flatMap(d => names.map(name => join(d, name))).find(isExec) ?? null;
}

/**
 * Detection never runs a model: installed = binary on PATH, ready = installed + an auth marker present.
 * @param {Partial<Machine>} [m]
 * @returns {DetectedAgent[]}
 */
export function detectAgents(m = host) {
  const { env, platform, isExec, exists } = { ...host, ...m };
  const home = env.HOME || env.USERPROFILE || '';
  // Joined to an empty or relative home, a marker would be looked for in the working directory, where a project's
  // own .claude/ folder would pass for a sign-in.
  /** @param {string} marker */
  const homeHas = marker => isAbsolute(home) && exists(join(home, marker));
  // Never the bare name on Windows: it cannot run a file without an extension, and npm puts a shell script there.
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  return AGENTS.map(a => {
    const path = findOnPath(env, exts.map(e => a.bin + e), isExec);
    const signedIn = a.auth.some(k => (k.startsWith('~/') ? homeHas(k.slice(2)) : !!env[k]));
    /** @type {DetectedAgent['status']} */
    const status = !path ? 'missing' : signedIn ? 'ready' : 'installed';
    return { id: a.id, name: a.name, path, status, active: !!(a.inside && env[a.inside]) };
  }).sort((x, y) => Number(y.active) - Number(x.active));
}

/**
 * status: the HTTP status the bridge answers with. detail: the agent's whole output, which only the bridge's
 * terminal shows, cleaned.
 * @param {number} status @param {string} message @param {string} [detail]
 */
const fail = (status, message, detail = '') => Object.assign(new Error(message), { status, detail });

// ports/SPEC.md: CSI sequences (private and intermediate bytes included) and OSC sequences ended by BEL or ST.
// eslint-disable-next-line no-control-regex -- matching terminal control characters is the point
const ESCAPE_SEQUENCE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)?/g;
// C0 and C1 control characters, DEL, and the other Unicode White_Space characters. Spelled out instead of `\s`,
// which also takes U+FEFF and differs from every other language's whitespace class.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const SPACE_OR_CONTROL = /[\x00-\x1f\x7f-\x9f\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/g;
// After cleaning, U+0020 is the only space.
const MOVE_CLAIM = /MOVE: *([^ ]+)/i;

/**
 * Agent output is hostile: escape sequences go, and every other control or space character becomes a space.
 * @param {string} text
 */
export const cleanOutput = text => text.replace(ESCAPE_SEQUENCE, '').replace(SPACE_OR_CONTROL, ' ');

/**
 * Agent output shown to people: cleaned, runs of spaces collapsed, trimmed, and cut to n characters (code
 * points, as every port counts them).
 * @param {unknown} text @param {number} [n]
 */
export const snippet = (text, n = SNIPPET_CHARS) =>
  [...cleanOutput(String(text)).replace(/ +/g, ' ').replace(/^ | $/g, '')].slice(0, n).join('');

const SHIM_TARGET = /"%~?dp0%\\([^"]+\.[cm]?js)"/i;

// npm installs CLIs on Windows as .cmd shims. Node cannot spawn those without cmd.exe, and cmd.exe would mangle
// the multi-line prompt and read < > as redirection, so run the shim's JavaScript target with node instead. Only
// node.exe will do: a node.cmd would bring cmd.exe back. Detection finds .cmd and .bat files on Windows alone.
/** @param {string} path @param {string[]} args @param {Pick<Machine, 'readText' | 'env' | 'isExec'>} m */
function commandFor(path, args, m) {
  if (!/\.(cmd|bat)$/i.test(path)) return [path, ...args];
  const target = SHIM_TARGET.exec(readShim(path, m))?.[1];
  if (!target) {
    const refusal = "is a batch file gnomus chess cannot run safely; install the CLI's native binary";
    throw fail(503, `${basename(path)} ${refusal}`);
  }
  const node = findOnPath(m.env, ['node.exe'], m.isExec);
  if (!node) throw fail(503, 'node is not on PATH, so the npm shim cannot run');
  return [node, join(dirname(path), target), ...args];
}

/**
 * A shim's text, or '' when it cannot be read: ports/SPEC.md refuses an unreadable shim like any other batch file.
 * @param {string} path @param {Pick<Machine, 'readText'>} m
 */
function readShim(path, m) {
  try {
    return m.readText(path);
  } catch {
    return '';
  }
}

/**
 * Validates the FEN and replays UCI moves from it, refusing anything illegal, so prompts only ever contain
 * engine-generated text.
 * @param {string} [fen] @param {readonly string[]} [moves]
 */
export function replay(fen = START, moves = []) {
  if (!validFen(fen)) throw fail(400, 'invalid FEN');
  const game = new Chess(fen);
  const san = [];
  for (const u of moves) {
    const m = game.moves().find(x => uci(x) === u);
    if (!m) throw fail(400, `illegal move ${snippet(u, ILLEGAL_MOVE_CHARS)}`);
    san.push(game.san(m));
    game.move(m);
  }
  return { game, san };
}

/** @param {Chess} game @param {readonly string[]} san */
export function buildPrompt(game, san) {
  const legal = game.moves().map(m => game.san(m));
  const side = game.turn === 'w' ? 'White' : 'Black';
  return `You are playing chess as ${side} in a game against a human. Do not use any tools.\n` +
    `Position (FEN): ${game.fen()}\n` +
    `Moves so far: ${san.length ? san.join(' ') : '(none)'}\n` +
    `Legal moves: ${legal.join(', ')}\n` +
    'Reply with exactly one line: MOVE: <one move copied from the legal moves list>';
}

/** A move as an agent wrote it, without markdown, quotes or check marks. @param {string} s */
const bareAgentMove = s => s.replace(/[*`"'.]/g, '').replace(/[+#]+$/, '');

/**
 * The legal move named after the reply's first MOVE:, or null.
 * @param {string} text
 * @param {Chess} game
 * @returns {Move | null}
 */
export function parseAgentMove(text, game) {
  const hit = MOVE_CLAIM.exec(cleanOutput(text));
  if (!hit) return null;
  const want = bareAgentMove(hit[1]).replaceAll('0-0-0', 'O-O-O').replaceAll('0-0', 'O-O');
  return game.moves().find(m => bareAgentMove(game.san(m)) === want || uci(m) === want.toLowerCase()) ?? null;
}

/** The agent's table entry and its path on this computer, or a 503. @param {string} agent @param {Machine} machine */
function installedAgent(agent, machine) {
  const entry = AGENTS.find(x => x.id === agent);
  const path = detectAgents(machine).find(x => x.id === agent)?.path;
  if (!entry || !path) throw fail(503, `${snippet(agent, AGENT_ID_CHARS)} is not available on this computer`);
  return { entry, path };
}

/**
 * Asks an agent for a move in the replayed game, retrying once, both attempts within one budget. A failed run
 * counts as an attempt, and its reason stands in for its output (ports/SPEC.md); a cancelled one ends the move.
 * signal: aborts the run (the bridge passes one that fires when the HTTP client goes away).
 * @param {{ agent: string, fen?: string | undefined, moves: readonly string[] }} request
 * @param {Partial<Machine>} [m]
 * @param {{ signal?: AbortSignal | undefined, budget?: number }} [options]
 */
export async function agentMove({ agent, fen, moves }, m = host, { signal, budget = MOVE_BUDGET_MS } = {}) {
  const machine = { ...host, ...m };
  const { entry, path } = installedAgent(agent, machine);
  const { game, san } = replay(fen, moves);
  if (!game.moves().length) throw fail(400, 'the game is over');
  const argv = commandFor(path, entry.args(buildPrompt(game, san)), machine);
  const deadline = machine.now() + budget;
  let shown = '';
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const timeout = Math.min(ATTEMPT_MS, deadline - machine.now());
    if (timeout < MIN_ATTEMPT_MS) break;
    const run = await machine.run(argv, { timeout, signal, env: machine.env }).then(
      output => ({ output, move: parseAgentMove(output, game) }),
      e => {
        const reason = e instanceof Error ? e.message : String(e);
        if (signal?.aborted) throw fail(502, `${agent} ${CANCELLED}`, reason);
        return { output: reason, move: null };
      });
    if (run.move) return { uci: uci(run.move), san: game.san(run.move), agent };
    shown = run.output;
  }
  throw fail(502, `${agent} did not answer with a legal move (${snippet(shown)})`, shown);
}
