// @ts-check
// A stand-in AI coding agent CLI for the conformance gate's agent tier. conformance.mjs installs it on a private
// PATH as `claude` and picks a behaviour with GNOMUS_FAKE_AGENT, so every port meets the same replies and the same
// misbehaving processes. The prompt itself is checked by each port's own suite: only the scripted behaviour reads
// it, and only to count the moves played so far.
import { spawn } from 'node:child_process';

/** @param {string | Uint8Array} data */
const write = data => process.stdout.write(data);
const HISTORY = /^Moves so far: (.*)$/m;
// Three times the 1 MiB of output ports/SPEC.md lets a port keep from one agent run.
const OVER_THE_CAP_BYTES = 3 << 20;
/**
 * The reply in GNOMUS_FAKE_REPLIES (moves separated by spaces) for this turn of the agent, which plays Black: after
 * 1, 3, 5... moves it gives the first, second, third... reply.
 */
const scriptedReply = () => {
  const history = process.argv.map(arg => HISTORY.exec(arg)?.[1]).find(found => found !== undefined) ?? '(none)';
  const played = history === '(none)' ? 0 : history.split(' ').length;
  return (process.env.GNOMUS_FAKE_REPLIES ?? '').split(' ')[Math.floor(played / 2)];
};
/**
 * Keeps this process alive for GNOMUS_FAKE_LINGER_MS milliseconds, as an agent that never finishes would. The gate
 * sets it far beyond the time it allows a port to stop the agent.
 */
const linger = () => {
  const ms = Number(process.env.GNOMUS_FAKE_LINGER_MS);
  if (!Number.isInteger(ms) || ms <= 0) throw new Error('fake agent: GNOMUS_FAKE_LINGER_MS is not a positive integer');
  setTimeout(() => {}, ms);
};
/**
 * A child that holds this agent's stdout and stderr after the agent has exited, then, if nothing has killed it
 * within GNOMUS_FAKE_SURVIVE_MS milliseconds, writes the file GNOMUS_FAKE_MARKER names and exits. On POSIX it stays
 * in the agent's process group, where the port's kill must reach it; detached there would start a new session out
 * of that reach.
 */
const leaveChildHoldingThePipes = () => {
  const mark = "require('node:fs').writeFileSync(process.env.GNOMUS_FAKE_MARKER, '')";
  const survive = `setTimeout(() => ${mark}, Number(process.env.GNOMUS_FAKE_SURVIVE_MS))`;
  const detached = process.platform === 'win32';
  spawn(process.execPath, ['-e', survive], { stdio: ['ignore', 'inherit', 'inherit'], detached }).unref();
};

/** @type {Record<string, () => void>} */
const BEHAVIOURS = {
  move: () => write('MOVE: e4\n'),
  scripted: () => write(`MOVE: ${scriptedReply()}\n`),
  'no-break space': () => write('MOVE:\u00a0e4\n'),
  'ideographic space': () => write('MOVE:\u3000e4\n'),
  'shared hostile reply': () =>
    write('\x1b]0;pwned title\x07 hello \x1b[?1049h\x1b[2J \x9b31m bell\x07 MOVE: \x1b[?25he4'),
  'error status': () => {
    write('MOVE: e4\n');
    process.exitCode = 3;
  },
  'text beyond Latin-1': () => write('\u4e2d\u6587 \u{1f600} no move here\n'),
  'long reply': () => write(`${'\u{1f600}'.repeat(150)}\n`),
  'raw C1 byte': () => write(Buffer.from([0x9b, 0x33, 0x31, 0x6d, 0x68, 0x69])),
  'invalid UTF-8': () => write(Buffer.from('61f09f9862eda08063c08064ff65e18066f49067f1808068e08069c2', 'hex')),
  'output over the cap': () => {
    linger();
    write(Buffer.alloc(OVER_THE_CAP_BYTES, 0x78));
  },
  'child holding the pipes': () => {
    leaveChildHoldingThePipes();
    write('MOVE: e4\n');
  },
  'character split across the streams': () => {
    write(Buffer.from([0xe4, 0xb8]));
    process.stderr.write(Buffer.from([0xad]));
  },
};

const behaviour = BEHAVIOURS[process.env.GNOMUS_FAKE_AGENT ?? ''];
if (behaviour) behaviour();
else {
  process.stderr.write(`fake agent: unknown GNOMUS_FAKE_AGENT ${JSON.stringify(process.env.GNOMUS_FAKE_AGENT)}\n`);
  process.exitCode = 2;
}
