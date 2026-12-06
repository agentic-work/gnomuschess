// Settings, overlays, keyboard shortcuts, the coach drawer, preferences and the automation hook.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootApp, settled } from './support.js';
import { sq } from '../../src/chess.js';
import { THEMES } from '../../src/themes.js';
import { speed } from '../../src/fx.js';
import { REPO } from '../../src/platform.js';

const line = (uci, san, score) =>
  ({ from: sq(uci.slice(0, 2)), to: sq(uci.slice(2, 4)), promotion: undefined, san, score, mate: 0 });
const START_LINES = [line('e2e4', 'e4', 30), line('d2d4', 'd4', 25), line('g1f3', 'Nf3', 20)];
const COACH_ON = { '/coach/health': () => ({ body: { available: true } }) };
const change = (app, id, value) => {
  app.$(id).value = value;
  app.$(id).dispatchEvent(new app.window.Event('change'));
};
const messages = app => [...app.$('coachLog').children].map(d => [d.className, d.innerHTML]);
const healthChecks = app => app.net.calls.filter(c => c.path === '/coach/health').length;
// Waits until the log holds count messages and nothing is still thinking.
const logged = (app, count) => app.until(() => messages(app).length === count &&
  !app.$('coachLog').querySelector('.thinking'));
const visibleWorld = app =>
  app.hook.scene.children.filter(c => c.isGroup && c.visible && !c.children.some(p => p.userData.t)).length;

test('choosing a world restyles the scene and is remembered', async t => {
  const app = await bootApp(t);
  change(app, 'theme', 'volcanic');
  assert.equal(app.hook.scene.background.getHexString(), THEMES.volcanic.background.slice(1));
  assert.equal(app.window.localStorage.getItem('gc-theme'), 'volcanic');
  assert.equal(visibleWorld(app), 1, 'exactly one environment is shown');
  app.hook.setTheme('arcane');
  assert.equal(app.$('theme').value, 'arcane');
});

test('a saved world and board scheme are restored, and unknown saved names are ignored', async t => {
  await t.test('known names', async st => {
    const app = await bootApp(st, { prefs: { 'gc-theme': 'arcane', 'gc-board': 'tournament' } });
    assert.equal(app.$('theme').value, 'arcane');
    assert.equal(app.$('board').value, 'tournament');
    assert.equal(app.hook.scene.background.getHexString(), THEMES.arcane.background.slice(1));
  });
  await t.test('names that are not themes, including inherited object keys', async st => {
    const app = await bootApp(st, { prefs: { 'gc-theme': 'constructor', 'gc-board': 'toString' } });
    assert.equal(app.$('theme').value, 'classic');
    assert.equal(app.$('board').value, 'theme');
  });
});

test('board colours override the world\'s squares and are remembered', async t => {
  const app = await bootApp(t);
  const tiles = app.hook.scene.children.find(c => c.isInstancedMesh && c.count === 64);
  change(app, 'board', 'tournament');
  const dark = new (tiles.instanceColor.array.constructor)(3);
  dark.set(tiles.instanceColor.array.subarray(sq('a1') * 3, sq('a1') * 3 + 3));
  assert.ok(dark[1] > dark[0] && dark[1] > dark[2], 'a1 is tournament green');
  assert.equal(app.window.localStorage.getItem('gc-board'), 'tournament');
});

test('the sound switch mutes, says so, and is remembered across visits', async t => {
  const app = await bootApp(t);
  assert.equal(app.$('sound').textContent, 'Sound on');
  app.$('sound').click();
  assert.equal(app.$('sound').textContent, 'Sound off');
  assert.equal(app.window.localStorage.getItem('gc-muted'), '1');
});

test('a visit after muting starts muted', async t => {
  const app = await bootApp(t, { prefs: { 'gc-muted': '1' } });
  assert.equal(app.$('sound').textContent, 'Sound off');
});

test('blocked storage leaves every preference at its default and the game playable', async t => {
  const blocked = window => Object.defineProperty(window, 'localStorage',
    { get() { throw new Error('SecurityError'); } });
  const app = await bootApp(t, { before: blocked });
  assert.equal(app.$('theme').value, 'classic');
  app.$('sound').click();
  assert.equal(app.$('sound').textContent, 'Sound off');
  change(app, 'theme', 'arcane');
  assert.equal(app.$('theme').value, 'arcane');
});

test('the speed button cycles 2x, 0.5x and back to 1x', async t => {
  const app = await bootApp(t);
  t.after(() => { speed.value = 1; });
  const labels = [1, 2, 3].map(() => { app.$('speed').click(); return [app.$('speed').textContent, speed.value]; });
  assert.deepEqual(labels, [['Speed 2x', 2], ['Speed 0.5x', 0.5], ['Speed 1x', 1]]);
});

test('the credits card opens from the menu, from typing "who", and closes by button, backdrop or Escape', async t => {
  const app = await bootApp(t);
  app.$('menuBtn').click();
  app.$('creditsBtn').click();
  assert.equal(app.$('menu').hidden, true);
  assert.equal(app.$('credits').hidden, false);
  app.$('credits').querySelector('.card').click();
  assert.equal(app.$('credits').hidden, false, 'a click on the card itself keeps it open');
  app.$('credits').click();
  assert.equal(app.$('credits').hidden, true);
  for (const k of ['W', 'h', 'o']) app.key(k);
  assert.equal(app.$('credits').hidden, false);
  app.$('closeCredits').click();
  assert.equal(app.$('credits').hidden, true);
  for (const k of ['w', 'h', 'o']) app.key(k);
  app.key('Escape');
  assert.equal(app.$('credits').hidden, true);
});

test('the console carries one credits line pointing at the source', async t => {
  const app = await bootApp(t);
  assert.equal(app.consoleInfo.mock.callCount(), 1);
  assert.equal(app.consoleInfo.mock.calls[0].arguments.at(-1), REPO);
  assert.match(app.consoleInfo.mock.calls[0].arguments[0], /Humans: type "who" on the board\./);
  const links = [...app.$('about').querySelectorAll('a')].map(a => a.getAttribute('href'));
  assert.deepEqual(links, ['https://gnomus.ai']);
});

test('the menu opens with M or its button, rechecks the coach and agents, and closes by button, backdrop or M',
  async t => {
  const app = await bootApp(t);
  const agentLookups = () => app.net.calls.filter(c => c.path === '/agent/agents').length;
  const [coachBefore, agentsBefore] = [healthChecks(app), agentLookups()];
  app.key('m');
  assert.equal(app.$('menu').hidden, false);
  await app.advance(50);
  assert.deepEqual([healthChecks(app), agentLookups()], [coachBefore + 1, agentsBefore + 1]);
  app.key('m');
  assert.equal(app.$('menu').hidden, true);
  app.$('menuBtn').click();
  app.$('menu').querySelector('.card').click();
  assert.equal(app.$('menu').hidden, false);
  app.$('menu').click();
  assert.equal(app.$('menu').hidden, true);
  app.$('menuBtn').click();
  app.$('closeMenu').click();
  assert.equal(app.$('menu').hidden, true);
});

test('New game in the menu closes the menu and restarts', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.hook.load('4k3/8/8/8/8/8/8/4K3 w - - 0 1');
  app.$('menuBtn').click();
  app.$('newGame').click();
  assert.equal(app.$('menu').hidden, true);
  assert.equal(app.hook.game.board.filter(Boolean).length, 32);
});

test('shortcuts are not taken from text fields, where Escape just leaves the field', async t => {
  const app = await bootApp(t);
  const input = app.$('coachInput');
  input.focus();
  app.key('m', input);
  assert.equal(app.$('menu').hidden, true);
  app.key('Escape', input);
  assert.notEqual(app.document.activeElement, input);
  app.key('Shift');
  assert.equal(app.$('menu').hidden, true, 'named keys other than Escape do nothing');
});

test('the coach drawer opens with C or its button, greets once, and closes with Escape', async t => {
  const app = await bootApp(t);
  app.key('c');
  assert.equal(app.$('coach').hidden, false);
  assert.equal(app.$('panel').style.visibility, 'hidden');
  assert.equal(app.document.activeElement, app.$('coachInput'));
  await app.advance(50);
  const greeting = 'Ask me why a move was played, what to play next, who is winning, or about your opening. ' +
    'I answer from the engine.';
  assert.deepEqual(messages(app), [['msg coach', greeting]]);
  app.$('coachClose').click();
  app.$('coachBtn').click();
  await app.advance(50);
  assert.equal(messages(app).length, 1);
  app.key('Escape');
  assert.equal(app.$('coach').hidden, true);
  assert.equal(app.$('panel').style.visibility, '');
});

test('with the model off the coach answers from the engine analysis of the position', async t => {
  const app = await bootApp(t);
  app.coach.respond = () => START_LINES;
  app.$('coachBtn').click();
  app.$('coachInput').value = 'What are the best moves for me now?';
  app.$('coachForm').requestSubmit();
  assert.equal(app.$('coachInput').value, '');
  await logged(app, 3);
  const [, question, answer] = messages(app);
  assert.deepEqual(question, ['msg user', 'What are the best moves for me now?']);
  assert.equal(answer[0], 'msg coach');
  assert.match(answer[1], /e4/);
  assert.deepEqual(app.coach.requests.map(r => [r.type, r.depth, r.n]), [['analyse', 3, 3]]);
});

test('with the model on, its answer is shown escaped, with **bold** kept as bold', async t => {
  const ask = () => ({ body: { text: 'Play **e4** <now>.' } });
  const app = await bootApp(t, { routes: { ...COACH_ON, '/coach/ask': ask } });
  app.coach.respond = () => START_LINES;
  assert.equal(app.$('coachBadge').textContent, 'On-device');
  assert.equal(app.$('coachOff').hidden, true);
  assert.match(app.$('coachStatus').innerHTML, /^<b>Gnomus AI<\/b> is ready/);
  app.$('coachChips').querySelector('[data-q^="Who is winning"]').click();
  await logged(app, 2);
  assert.deepEqual(messages(app)[1], ['msg coach', 'Play <b>e4</b> &lt;now&gt;.']);
});

test('a coach model failure is reported in the log', async t => {
  const ask = () => ({ status: 503, body: { error: 'the model is busy' } });
  const app = await bootApp(t, { routes: { ...COACH_ON, '/coach/ask': ask } });
  app.coach.respond = () => START_LINES;
  app.$('coachChips').querySelector('[data-q^="Tell me the history"]').click();
  await logged(app, 2);
  assert.deepEqual(messages(app)[1], ['msg note', 'Gnomus AI could not answer: the model is busy']);
});

test('blank questions, chip-bar gaps and questions asked while one is pending are ignored', async t => {
  const app = await bootApp(t);
  app.$('coachInput').value = '   ';
  app.$('coachForm').requestSubmit();
  app.$('coachChips').click();
  await app.advance(50);
  assert.equal(messages(app).length, 0);
  app.$('coachChips').querySelector('button').click();
  app.$('coachChips').querySelector('button').click();
  await app.advance(50);
  assert.equal(messages(app).filter(([cls]) => cls === 'msg user').length, 1);
});

test('after each computer move the open coach comments on it, unless commentary is switched off', async t => {
  for (const auto of [true, false]) {
    await t.test(`auto comment ${auto}`, async st => {
      const app = await bootApp(st);
      app.$('autoCoach').checked = auto;
      app.coach.respond = request => (request.n === 99 ? [line('e7e5', 'e5', -20)] : START_LINES);
      app.engine.respond = () => ({ from: sq('e7'), to: sq('e5') });
      await settled(app);
      app.$('coachBtn').click();
      app.click(sq('e2'));
      app.click(sq('e4'));
      await app.until(() => app.hook.game.history.length === 2 && !app.hook.busy);
      await app.advance(100);
      assert.equal(messages(app).some(([cls]) => cls === 'msg note'), auto);
    });
  }
});

test('Gnomus speaking while the coach is open is also written to the log', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.$('coachBtn').click();
  app.click(sq('e2'));
  app.click(sq('e4'));
  await app.until(() => app.hook.game.history.length === 1);
  app.engine.fail('gone');
  await app.advance(50);
  assert.deepEqual(messages(app).at(-1), ['msg gnomus',
    'Gnomus: The engine stopped (gone). Start a new game to keep playing.']);
});

test('the coach is rechecked on window focus while it is off, and on request', async t => {
  const app = await bootApp(t);
  const before = healthChecks(app);
  app.window.dispatchEvent(new app.window.Event('focus'));
  app.document.querySelector('.recheckAI').click();
  await app.advance(50);
  assert.equal(healthChecks(app), before + 2);
});

test('a coach that is on is not rechecked on window focus', async t => {
  const app = await bootApp(t, { routes: COACH_ON });
  const before = healthChecks(app);
  app.window.dispatchEvent(new app.window.Event('focus'));
  await app.advance(50);
  assert.equal(healthChecks(app), before);
});

test('a browser cannot open the Apple Intelligence settings, so it offers no button', async t => {
  const app = await bootApp(t);
  assert.equal(app.$('coachOffBtns').hidden, true);
  assert.equal(app.$('coachSettingsBtns').hidden, true);
});

test('the Mac app offers to open the Apple Intelligence settings while the coach is off', async t => {
  const app = await bootApp(t, { url: 'http://127.0.0.1:5199/?app=1' });
  assert.equal(app.$('coachOffBtns').hidden, false);
  assert.equal(app.$('coachOffText').textContent, 'Apple Intelligence is turned off.');
  app.document.querySelector('.openAI').click();
  await app.advance(50);
  assert.deepEqual(app.net.calls.filter(c => c.path === '/coach/open-settings').map(c => c.init.method), ['POST']);
});

test('in a browser there is no window.gnomus: a global with full game control is not published', async t => {
  const app = await bootApp(t);
  assert.equal(app.window.gnomus, undefined);
  assert.equal(app.document.documentElement.dataset.shell, 'browser');
  assert.equal(app.document.body.classList.contains('native'), false);
});

test('the Mac app publishes the automation hook as window.gnomus, with the shape its self-test uses', async t => {
  const app = await bootApp(t, { url: 'http://127.0.0.1:5199/?app=1' });
  assert.equal(app.window.gnomus, app.hook);
  assert.equal(app.document.body.classList.contains('native'), true);
  assert.deepEqual(Object.keys(app.hook), ['game', 'execute', 'renderer', 'scene', 'speed', 'killOverride', 'setTheme',
    'fps', 'busy', 'sync', 'newGame', 'setMode', 'load']);
});

test('the hook drives the game: execute plays a legal move and ignores an illegal one; setMode changes who moves',
  async t => {
  const app = await bootApp(t);
  await settled(app);
  app.hook.setMode('pvp');
  await app.hook.execute({ from: sq('e2'), to: sq('e5') });
  assert.equal(app.hook.game.history.length, 0);
  const done = app.hook.execute({ from: sq('e2'), to: sq('e4') });
  await app.until(() => app.hook.game.history.length === 1);
  await app.advance(1500);
  await done;
  assert.equal(app.hook.busy, false);
  assert.deepEqual(app.engine.requests, [], 'two players: the engine is not asked');
  app.hook.sync(false);
  assert.equal(app.hook.scene.children.find(c => c.isGroup && c.children.some(p => p.userData.t)).children.length, 32);
});

test('the frame rate is measured every two seconds of frames and shadows re-render only while something moves',
  async t => {
  const app = await bootApp(t);
  assert.equal(app.hook.fps, 0);
  await settled(app);
  assert.equal(Math.round(app.hook.fps), 20, '50 ms frames');
  assert.equal(app.renderer.shadowMap.needsUpdate, false);
  app.click(sq('e2'));
  await app.advance(50);
  assert.equal(app.renderer.shadowMap.needsUpdate, true);
});

test('the native shells report their platform, and phones show the pairing form', async t => {
  const app = await bootApp(t, { before: window => { window.Capacitor = { getPlatform: () => 'android' }; } });
  assert.equal(app.document.documentElement.dataset.os, 'android');
  assert.equal(app.document.documentElement.dataset.shell, 'native');
  assert.equal(app.$('pairForm').hidden, false);
});

test('with the model on, the coach greets as Gnomus AI', async t => {
  const app = await bootApp(t, { routes: COACH_ON });
  app.$('coachBtn').click();
  await logged(app, 1);
  assert.match(messages(app)[0][1], /^Hi, I'm Gnomus AI, your chess coach\./);
});

test('after the game ends the coach answers without asking the engine about the final position', async t => {
  const app = await bootApp(t);
  app.coach.respond = () => START_LINES;
  await settled(app);
  app.hook.load('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1');
  app.click(sq('a1'));
  app.click(sq('a8'));
  await app.until(() => !app.hook.busy);
  app.$('coachChips').querySelector('[data-q^="Who is winning"]').click();
  await logged(app, 2);
  assert.deepEqual(app.coach.requests.map(r => r.n), [99], 'only the review of the mating move');
});
