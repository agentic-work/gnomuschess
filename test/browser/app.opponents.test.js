// Who plays Black: the engine worker (and its failure modes), Gnomus AI on the coach model, and AI coding agents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootApp, settled } from './support.js';
import { sq } from '../../src/chess.js';

const line = (uci, san, score, mate = 0) =>
  ({ from: sq(uci.slice(0, 2)), to: sq(uci.slice(2, 4)), promotion: undefined, san, score, mate });
const BLACK_LINES = [
  line('e7e5', 'e5', 20), line('d7d5', 'd5', 0), line('g8f6', 'Nf6', -400), line('a7a5', 'a5', -300, 2),
];
const WHITE_LINES = [line('e2e4', 'e4', 30), line('d2d4', 'd4', 25)];
const COACH_ON = { '/coach/health': () => ({ body: { available: true } }) };

async function playE4(app) {
  await settled(app);
  app.click(sq('e2'));
  app.click(sq('e4'));
  await app.until(() => app.hook.game.history.length === 1);
}

function choose(app, value) {
  app.$('opponent').value = value;
  app.$('opponent').dispatchEvent(new app.window.Event('change'));
}

test('the engine worker is asked for a move with the position and the chosen strength', async t => {
  const app = await bootApp(t);
  app.$('depth').value = '4';
  await playE4(app);
  await app.advance(50);
  const [request] = app.engine.requests;
  assert.deepEqual(request, { type: 'move', fen: app.hook.game.fen(), depth: 4, id: 1 });
  assert.equal(app.engine.url.pathname.endsWith('/src/aiWorker.js'), true);
  assert.deepEqual(app.engine.options, { type: 'module' });
});

test('replies are matched to requests by id, so a late reply for another request is ignored', async t => {
  const app = await bootApp(t);
  await playE4(app);
  app.engine.reply(99, { from: sq('d7'), to: sq('d5') });
  app.engine.reply(1, { from: sq('e7'), to: sq('e5') });
  await app.until(() => app.hook.game.history.length === 2);
  assert.equal(app.hook.game.board[sq('e5')].t, 'p');
});

test('an engine that crashes or sends an unreadable message stops the game with a message instead of hanging',
  async t => {
  for (const [name, fail, reason] of [
    ['error', app => app.engine.fail('out of memory'), 'out of memory'],
    ['messageerror', app => app.engine.onmessageerror({ preventDefault() {} }), 'the engine stopped'],
  ]) {
    await t.test(name, async st => {
      const app = await bootApp(st);
      await playE4(app);
      fail(app);
      await app.advance(50);
      assert.equal(app.hook.busy, false);
      assert.equal(app.$('speech').textContent, `The engine stopped (${reason}). Start a new game to keep playing.`);
      assert.equal(app.$('speech').dataset.who, 'gnomus chess');
      assert.equal(app.$('statusText').textContent, 'Black to move');
    });
  }
});

test('an engine failure after a new game is not reported: that request no longer matters', async t => {
  const app = await bootApp(t);
  await playE4(app);
  app.$('again').click();
  app.engine.fail('late');
  await app.advance(50);
  assert.equal(app.$('speech').textContent, '');
});

test('the speech bubble fades after six seconds', async t => {
  const app = await bootApp(t);
  await playE4(app);
  app.engine.fail('x');
  await app.advance(5900);
  assert.equal(app.$('speech').classList.contains('show'), true);
  await app.advance(200);
  assert.equal(app.$('speech').classList.contains('show'), false);
});

test('Gnomus AI picks among the engine candidates within 1.5 pawns and says something', async t => {
  const prompts = [];
  const app = await bootApp(t, { routes: { ...COACH_ON, '/coach/ask': init => {
    prompts.push(JSON.parse(init.body).prompt);
    return { body: { text: 'MOVE: d5\nSAY: The centre is mine!' } };
  } } });
  app.coach.respond = request => (request.n === 99 ? WHITE_LINES : BLACK_LINES);
  choose(app, 'gnomus');
  assert.equal(app.$('diffRow').style.display, 'none', 'strength applies to the engine only');
  await playE4(app);
  assert.equal(app.$('statusText').textContent, 'Gnomus is thinking…');
  await app.until(() => app.hook.game.history.length === 2);
  assert.equal(app.hook.game.board[sq('d5')].t, 'p');
  assert.equal(app.$('speech').textContent, 'The centre is mine!');
  assert.match(prompts[0], /Candidate moves, best first: e5 \(−0\.20\), d5 \(\+0\.00\), a5 \(\+3\.00\)\.\n/,
    'a5 is 3 pawns worse but mates');
  assert.doesNotMatch(prompts[0], /Nf6/, 'four pawns worse and no mate: not a candidate');
  assert.deepEqual(app.engine.requests, [], 'the engine worker was not needed');
});

test('the 1.5-pawn window includes a move exactly 150 centipawns worse and excludes one 151 worse', async t => {
  const prompts = [];
  const app = await bootApp(t, { routes: { ...COACH_ON, '/coach/ask': init => {
    prompts.push(JSON.parse(init.body).prompt);
    return { body: { text: 'MOVE: e5' } };
  } } });
  const edge = [line('e7e5', 'e5', 20), line('c7c5', 'c5', 20 - 150), line('b8c6', 'Nc6', 20 - 151)];
  app.coach.respond = request => (request.n === 99 ? WHITE_LINES : edge);
  choose(app, 'gnomus');
  await playE4(app);
  await app.until(() => app.hook.game.history.length === 2);
  assert.match(prompts[0], /Candidate moves, best first: e5 \(−0\.20\), c5 \(\+1\.30\)\.\n/);
});

test('Gnomus AI asks the engine for five lines and states only the top three as position facts', async t => {
  const prompts = [];
  const app = await bootApp(t, { routes: { ...COACH_ON, '/coach/ask': init => {
    prompts.push(JSON.parse(init.body).prompt);
    return { body: { text: 'MOVE: e5' } };
  } } });
  const level = [['e7e5', 'e5'], ['d7d5', 'd5'], ['c7c5', 'c5'], ['g8f6', 'Nf6'], ['b8c6', 'Nc6']]
    .map(([uci, san]) => line(uci, san, 0));
  app.coach.respond = request => (request.n === 99 ? WHITE_LINES : level);
  choose(app, 'gnomus');

  await playE4(app);
  await app.until(() => app.hook.game.history.length === 2);

  assert.ok(app.coach.requests.some(r => r.type === 'analyse' && r.n === 5), 'five engine lines asked for');
  assert.match(prompts[0], /Engine top moves for Black: e5 [^|]+ \| d5 [^|]+ \| c5 [^|]+\.\n/);
  assert.match(prompts[0], /Candidate moves, best first: e5 \S+, d5 \S+, c5 \S+, Nf6 \S+, Nc6 \S+\.\n/);
});

test('when Gnomus AI names no candidate, the best engine line is played', async t => {
  const ask = () => ({ body: { text: 'I like turtles.' } });
  const app = await bootApp(t, { routes: { ...COACH_ON, '/coach/ask': ask } });
  app.coach.respond = request => (request.n === 99 ? WHITE_LINES : BLACK_LINES);
  choose(app, 'gnomus');
  await playE4(app);
  await app.until(() => app.hook.game.history.length === 2);
  assert.equal(app.hook.game.board[sq('e5')].t, 'p');
  assert.equal(app.$('speech').textContent, '');
});

test('with Gnomus AI switched off, Gnomus says so and the engine moves for it', async t => {
  const app = await bootApp(t);
  choose(app, 'gnomus');
  app.engine.respond = () => ({ from: sq('c7'), to: sq('c5') });
  await playE4(app);
  await app.until(() => app.hook.game.history.length === 2);
  assert.equal(app.$('speech').textContent,
    "I can't think right now (Gnomus AI is switched off), so my engine moved for me.");
  assert.equal(app.hook.game.board[sq('c5')].t, 'p');
});

const CLAUDE = { id: 'claude', name: 'Claude Code', status: 'ready', active: true };
const CODEX = { id: 'codex', name: 'Codex CLI', status: 'installed', active: false };

test('agent CLIs found by the bridge become opponents, and a saved agent choice is restored', async t => {
  const agents = () => ({ body: { agents: [CLAUDE, CODEX] } });
  const app = await bootApp(t, { prefs: { 'gc-opponent': 'agent:codex' }, routes: { '/agent/agents': agents } });
  const options = [...app.$('opponent').options].map(o => [o.value, o.textContent]);
  assert.deepEqual(options.slice(2), [['agent:claude', 'Claude Code'], ['agent:codex', 'Codex CLI (not signed in?)']]);
  assert.equal(app.$('opponent').value, 'agent:codex');
  assert.equal(app.$('agentStatus').textContent, 'Found: Claude Code, Codex CLI. Pick one as the Opponent above.');
});

test('an agent opponent gets the game as start position plus UCI moves, and its move is played', async t => {
  const bodies = [];
  const app = await bootApp(t, { prefs: { 'gc-opponent': 'agent:claude' }, routes: {
    '/agent/agents': () => ({ body: { agents: [CLAUDE] } }),
    '/agent/move': init => {
      bodies.push(JSON.parse(init.body));
      return { body: { uci: 'g8f6', san: 'Nf6', agent: 'claude' } };
    },
  } });
  await playE4(app);
  assert.equal(app.$('statusText').textContent, 'Claude Code is thinking…');
  await app.until(() => app.hook.game.history.length === 2);
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  assert.deepEqual(bodies, [{ agent: 'claude', fen: start, moves: ['e2e4'] }]);
  assert.equal(app.hook.game.board[sq('f6')].t, 'n');
});

test('when the agent fails, the player is told and the engine plays instead', async t => {
  const app = await bootApp(t, { prefs: { 'gc-opponent': 'agent:claude' }, routes: {
    '/agent/agents': () => ({ body: { agents: [CLAUDE] } }),
    '/agent/move': () => ({ status: 504, body: { error: 'Claude Code took too long' } }),
  } });
  app.engine.respond = () => ({ from: sq('e7'), to: sq('e5') });
  await playE4(app);
  await app.until(() => app.hook.game.history.length === 2);
  assert.equal(app.$('speech').textContent,
    'Claude Code could not move (Claude Code took too long). The engine played instead.');
});

test('a new game cancels the agent request, and its late failure is not reported', async t => {
  let release, signal;
  const app = await bootApp(t, { prefs: { 'gc-opponent': 'agent:claude' }, routes: {
    '/agent/agents': () => ({ body: { agents: [CLAUDE] } }),
    '/agent/move': init => { signal = init.signal; return new Promise(resolve => { release = resolve; }); },
  } });
  await playE4(app);
  await app.advance(50);
  app.$('again').click();
  assert.equal(signal.aborted, true);
  release({ status: 499, body: { error: 'aborted' } });
  await app.advance(600);
  assert.equal(app.$('speech').textContent, '');
  assert.deepEqual(app.engine.requests, []);
});

test('choosing an opponent is remembered and updates the settings rows', async t => {
  const app = await bootApp(t);
  choose(app, 'gnomus');
  assert.equal(app.window.localStorage.getItem('gc-opponent'), 'gnomus');
  choose(app, 'engine');
  assert.equal(app.$('diffRow').style.display, '');
});

test('an unknown saved opponent falls back to the engine', async t => {
  const app = await bootApp(t, { prefs: { 'gc-opponent': 'agent:gone' } });
  assert.equal(app.$('opponent').value, 'engine');
});

test('when the analysis lacks the played move, the review counts it as no loss', async t => {
  const prompts = [];
  const app = await bootApp(t, { routes: { ...COACH_ON, '/coach/ask': init => {
    prompts.push(JSON.parse(init.body).prompt);
    return { body: { text: 'MOVE: e5\nSAY: Fine.' } };
  } } });
  app.coach.respond = request => (request.n === 99 ? [line('d2d4', 'd4', 40)] : BLACK_LINES);
  choose(app, 'gnomus');
  await playE4(app);
  await app.until(() => app.hook.game.history.length === 2);
  assert.match(prompts[0], /Last move: White played e4 — [^\n]*the best move/);
});
