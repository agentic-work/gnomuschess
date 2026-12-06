// Playing a game in the real app: board placement, click-to-move, special moves, game end, undo and two players.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootApp, settled } from './support.js';
import { sq } from '../../src/chess.js';
import { sfx } from '../../src/audio.js';

const at = (app, name) => app.hook.game.board[sq(name)];
const pieceMeshes = app => app.hook.scene.children.find(c => c.isGroup && c.children.some(p => p.userData.t)).children;
const meshOn = (app, name) =>
  pieceMeshes(app).find(m => m.position.x === (sq(name) & 7) - 3.5 && m.position.z === 3.5 - (sq(name) >> 3));
const replyWith = (app, uci) => {
  app.engine.respond = () => ({ from: sq(uci.slice(0, 2)), to: sq(uci.slice(2, 4)) });
};

// Clicks a move and waits until it is on the board and the app is idle or waiting for the computer.
async function play(app, from, to) {
  const plies = app.hook.game.history.length;
  app.click(sq(from));
  app.click(sq(to));
  await app.until(() => app.hook.game.history.length > plies);
  await app.until(() => !app.hook.busy || app.$('statusText').textContent.endsWith('thinking…'));
}

test('a new game drops all 32 pieces onto their start squares', async t => {
  const app = await bootApp(t);
  const waiting = pieceMeshes(app).filter(m => !m.visible);
  assert.ok(waiting.length > 0 && waiting.every(m => m.position.y === 7), 'later pieces still wait above the board');
  await settled(app);
  const meshes = pieceMeshes(app);
  assert.equal(meshes.length, 32);
  const notLanded = meshes.filter(m => !m.visible || m.position.y !== 0);
  assert.deepEqual(notLanded.map(m => `${m.userData.t}${m.userData.c} at height ${m.position.y}`), []);
  assert.equal(meshOn(app, 'e1').userData.t + meshOn(app, 'e1').userData.c, 'kw');
  assert.equal(meshOn(app, 'd8').userData.t + meshOn(app, 'd8').userData.c, 'qb');
  assert.equal(app.$('statusText').textContent, 'White to move');
});

test('clicking a piece lifts it and marks every square it can reach', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.click(sq('g1'));
  const markers = app.hook.scene.children.filter(c => c.isMesh && c.renderOrder === 2 && c.visible);
  assert.deepEqual(markers.map(m => [m.position.x, m.position.z]).sort(), [[1.5, 1.5], [3.5, 1.5]], 'Nf3 and Nh3');
  await app.advance(200);
  assert.ok(meshOn(app, 'g1').position.y > 0.1, 'the selected knight hovers');
});

test('clicking a target square plays the move, records it and hands the turn to the engine', async t => {
  const app = await bootApp(t);
  await settled(app);
  await play(app, 'e2', 'e4');
  assert.equal(at(app, 'e4').t, 'p');
  assert.deepEqual(app.engine.requests.map(r => ({ type: r.type, depth: r.depth, id: r.id })),
    [{ type: 'move', depth: 3, id: 1 }]);
  assert.equal(app.$('statusText').textContent, 'Black is thinking…');
  replyWith(app, 'e7e5');
  app.engine.reply(1, { from: sq('e7'), to: sq('e5') });
  await app.until(() => app.hook.game.turn === 'w' && !app.hook.busy);
  assert.equal(app.$('moves').innerHTML, '<li><span class="">e4</span><span class="">e5</span></li>');
});

test('a reply arriving faster than the minimum think time is held back until 450 ms have passed', async t => {
  const app = await bootApp(t);
  await settled(app);
  replyWith(app, 'e7e5');
  await play(app, 'e2', 'e4');
  const pawn = meshOn(app, 'e7');
  await app.advance(350);
  assert.equal(meshOn(app, 'e7').uuid, pawn.uuid, 'still thinking: the reply has not left its square');
  assert.equal(pawn.position.y, 0, 'still thinking: the reply has not lifted off the board');
  await app.until(() => app.hook.game.history.length === 2, 1000);
});

test('clicks that cannot act do nothing: drags, the wrong side, off-board, and re-clicking the selection', async t => {
  const app = await bootApp(t);
  await settled(app);
  const e2 = app.screenPoint(sq('e2'), 0.3);
  app.pointer('pointerdown', e2);
  app.pointer('pointerup', { clientX: e2.clientX + 20, clientY: e2.clientY });
  app.pointer('pointerup', e2);
  app.click(sq('e7'));
  app.pointer('pointerdown', { clientX: 1, clientY: 1 });
  app.pointer('pointerup', { clientX: 1, clientY: 1 });
  app.click(sq('e2'));
  app.click(sq('e2'));
  app.click(sq('d2'));
  app.click(sq('e5'));
  await app.advance(100);
  assert.equal(app.hook.game.history.length, 0, 'only a legal destination of a selected piece moves anything');
  assert.equal(app.hook.scene.children.filter(c => c.renderOrder === 2 && c.visible).length, 0,
    'a dead click deselects');
  await play(app, 'd2', 'd4');
  assert.equal(at(app, 'd4').t, 'p');
});

test('a press released up to 6 px from where it started is a click; one pixel further is a camera drag', async t => {
  for (const [travel, moved] of [[6, 1], [7, 0]]) {
    await t.test(`${travel} px`, async st => {
      const app = await bootApp(st);
      await settled(app);
      app.click(sq('e2'));
      const e4 = app.screenPoint(sq('e4'), 0);
      app.pointer('pointerdown', e4);
      app.pointer('pointerup', { clientX: e4.clientX + travel, clientY: e4.clientY });
      await app.advance(1000);
      assert.equal(app.hook.game.history.length, moved);
    });
  }
});

test('the cursor shows a hand over the pieces and squares the player can act on', async t => {
  const app = await bootApp(t);
  await settled(app);
  const hover = name => {
    app.pointer('pointermove', app.screenPoint(sq(name), app.hook.game.board[sq(name)] ? 0.3 : 0));
    return app.$('c').style.cursor;
  };
  assert.equal(hover('e2'), 'pointer');
  assert.equal(hover('e7'), '');
  assert.equal(hover('e4'), '');
  app.click(sq('e2'));
  assert.equal(hover('e4'), 'pointer');
  app.pointer('pointermove', { clientX: 1, clientY: 1 });
  assert.equal(app.$('c').style.cursor, '');
});

test('a capture plays the attacker\'s kill, names it, and removes the victim once its debris has fallen', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.hook.killOverride.index = 0;
  t.after(() => { app.hook.killOverride.index = null; });
  app.hook.load('4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1');
  const victim = meshOn(app, 'd5');
  await play(app, 'e4', 'd5');
  assert.equal(app.$('banner').innerHTML, '<small>Pawn</small>Shield &amp; Spear');
  assert.equal(app.$('capByW').textContent, '♟');
  assert.equal(app.$('moves').innerHTML, '<li><span class="cap">exd5</span></li>');
  assert.equal(pieceMeshes(app).includes(victim), true, 'kept while its shards fly');
  await app.advance(2600);
  assert.equal(pieceMeshes(app).includes(victim), false);
  assert.equal(meshOn(app, 'd5').userData.c, 'w');
});

test('castling moves the rook too, on both wings', async t => {
  for (const [king, rook, rookTo] of [['g1', 'h1', 'f1'], ['c1', 'a1', 'd1']]) {
    await t.test(`e1-${king}`, async st => {
      const app = await bootApp(st);
      await settled(app);
      app.hook.load('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
      const rookMesh = meshOn(app, rook);
      await play(app, 'e1', king);
      await app.advance(800);
      assert.equal(meshOn(app, rookTo).uuid, rookMesh.uuid, `${rook} rook lands on ${rookTo}`);
    });
  }
});

test('promotion asks which piece, and the chosen piece replaces the pawn', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.hook.load('7k/P7/8/8/8/8/8/K7 w - - 0 1');
  app.click(sq('a7'));
  app.click(sq('a8'));
  assert.equal(app.$('promo').hidden, false);
  app.$('promo').querySelector('[data-p="n"]').click();
  assert.equal(app.$('promo').hidden, true);
  await app.until(() => !app.hook.busy || app.hook.game.turn === 'b');
  await app.advance(1000);
  assert.equal(at(app, 'a8').t, 'n');
  assert.equal(meshOn(app, 'a8').userData.t, 'n');
  assert.equal(app.$('banner').innerHTML, '<small>Ascension</small>Knight');
});

test('a promotion choice made after the position changed is ignored', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.hook.load('7k/P7/8/8/8/8/8/K7 w - - 0 1');
  app.click(sq('a7'));
  app.click(sq('a8'));
  app.$('again').click();
  assert.equal(app.$('promo').hidden, true, 'a new game closes the dialog');
  app.$('promo').querySelector('[data-p="q"]').click();
  await app.advance(1500);
  assert.equal(app.hook.game.history.length, 0);
});

test('a move that gives check announces it and keeps the game going', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.hook.load('4k3/8/8/8/8/8/8/R3K3 w - - 0 1');
  await play(app, 'a1', 'a8');
  assert.equal(app.$('banner').textContent, 'Check');
  assert.equal(app.$('banner').className, 'check show');
  assert.equal(app.$('statusText').textContent, 'Black is thinking…');
  await app.advance(1200);
  assert.equal(app.$('banner').className, 'check');
});

test('checkmate topples the king and shows who won', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.hook.load('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1');
  await play(app, 'a1', 'a8');
  assert.equal(app.$('statusText').textContent, 'Checkmate · White wins');
  assert.equal(meshOn(app, 'g8').visible, false, 'the king flew apart');
  assert.equal(app.$('over').hidden, true);
  await app.advance(1000);
  assert.equal(app.$('over').hidden, false);
  assert.equal(app.$('overTitle').textContent, 'White wins');
  assert.equal(app.$('overSub').textContent, 'Checkmate');
  assert.deepEqual(app.engine.requests, [], 'nobody moves after mate');
});

test('a new game during the checkmate finale cancels the result card', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.hook.load('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1');
  app.click(sq('a1'));
  app.click(sq('a8'));
  await app.until(() => app.hook.game.history.length === 1);
  app.hook.newGame();
  await app.advance(3000);
  assert.equal(app.$('over').hidden, true);
});

test('stalemate and dead positions end the game as a truce', async t => {
  for (const [fen, from, to, title] of [
    ['7k/4Q3/6K1/8/8/8/8/8 w - - 0 1', 'e7', 'f7', 'Stalemate'],
    ['7k/8/8/8/8/8/1n6/K7 w - - 0 1', 'a1', 'b2', 'Draw'],
  ]) {
    await t.test(title, async st => {
      const app = await bootApp(st);
      await settled(app);
      app.hook.load(fen);
      await play(app, from, to);
      assert.equal(app.$('over').hidden, false);
      assert.equal(app.$('overTitle').textContent, title);
      assert.equal(app.$('overSub').textContent, 'The battle ends in a truce');
      assert.equal(app.$('statusText').textContent, title);
    });
  }
});

test('undo against the computer takes back its reply too; the u key does the same', async t => {
  const app = await bootApp(t);
  await settled(app);
  replyWith(app, 'e7e5');
  await play(app, 'e2', 'e4');
  await app.until(() => app.hook.game.history.length === 2 && !app.hook.busy);
  app.key('u');
  assert.equal(app.hook.game.history.length, 0);
  assert.equal(app.$('moves').innerHTML, '');
  assert.equal(meshOn(app, 'e2').userData.t, 'p');
});

test('undo waits while a move animates or the computer thinks', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.click(sq('e2'));
  app.click(sq('e4'));
  app.$('undo').click();
  await app.until(() => app.hook.game.history.length === 1);
  app.$('undo').click();
  assert.equal(app.hook.game.history.length, 1);
});

test('an illegal engine reply is refused: the board stays as it was and the player may undo their move', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.engine.respond = () => ({ from: sq('a1'), to: sq('h8') });
  await play(app, 'e2', 'e4');
  await app.until(() => !app.hook.busy);
  assert.equal(app.hook.game.history.length, 1);
  assert.equal(app.$('statusText').textContent, 'Black to move');
  app.$('undo').click();
  assert.equal(app.hook.game.history.length, 0);
});

test('in two-player mode both sides move by hand and the camera turns to the side to move', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.$('mode').querySelector('[data-mode="pvp"]').click();
  assert.equal(app.$('oppRow').style.display, 'none');
  await settled(app);
  await play(app, 'e2', 'e4');
  assert.ok(app.renderer.camera.position.z < 0, 'black\'s view');
  await play(app, 'e7', 'e5');
  assert.ok(app.renderer.camera.position.z > 0, 'white\'s view');
  assert.deepEqual(app.engine.requests, []);
  app.$('undo').click();
  assert.equal(app.hook.game.history.length, 1, 'one ply at a time');
});

test('the mode switch ignores clicks between its buttons and while a move animates', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.$('mode').click();
  app.click(sq('e2'));
  app.click(sq('e4'));
  app.$('mode').querySelector('[data-mode="pvp"]').click();
  await app.until(() => !app.hook.busy || app.hook.game.turn === 'b');
  assert.equal(app.$('mode').querySelector('.on').dataset.mode, 'ai');
  assert.equal(app.hook.game.history.length, 1);
});

test('a move whose animation fails leaves the board in step with the game and playable', async t => {
  const app = await bootApp(t);
  await settled(app);
  t.mock.method(sfx, 'place', () => { throw new Error('audio glitch'); }, { times: 1 });
  app.click(sq('e2'));
  app.click(sq('e4'));
  await app.until(() => !app.hook.busy);
  assert.equal(app.$('speech').textContent,
    'That move could not be shown (audio glitch). The board is back in step with the game.');
  assert.equal(app.hook.game.history.length, 0);
  assert.equal(meshOn(app, 'e2').userData.t, 'p');
  await play(app, 'e2', 'e4');
  assert.equal(app.hook.game.history.length, 1);
});

test('loading a position while a piece is selected clears the selection', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.click(sq('e2'));
  app.hook.load('4k3/8/8/8/8/8/8/4K3 w - - 0 1');
  await app.advance(100);
  assert.equal(app.hook.scene.children.filter(c => c.renderOrder === 2 && c.visible).length, 0);
  assert.equal(pieceMeshes(app).length, 2);
});

test('status text names the winner, the draw kind, who is thinking, and check', async () => {
  const { statusText } = await import('../../src/main.js');
  const { Chess } = await import('../../src/chess.js');
  const cases = [
    ['6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', null, 'White to move'],
    ['R5k1/5ppp/8/8/8/8/8/6K1 b - - 0 1', null, 'Checkmate · White wins'],
    ['8/8/8/8/8/6k1/6q1/7K w - - 0 1', null, 'Checkmate · Black wins'],
    ['7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', null, 'Stalemate'],
    ['7k/8/8/8/8/8/8/K7 w - - 0 1', null, 'Draw'],
    ['4k3/8/8/8/8/8/8/R3K3 b - - 0 1', 'Codex CLI', 'Codex CLI is thinking…'],
    ['R3k3/8/8/8/8/8/8/4K3 b - - 0 1', null, 'Black to move · CHECK'],
  ];
  for (const [fen, thinker, expected] of cases) assert.equal(statusText(new Chess(fen), thinker), expected, fen);
});

test('a promotion cancelled by a new game while the pawn shrinks never places the new piece', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.hook.load('7k/P7/8/8/8/8/8/K7 w - - 0 1');
  app.click(sq('a7'));
  app.click(sq('a8'));
  app.$('promo').querySelector('[data-p="q"]').click();
  await app.until(() => app.$('banner').textContent === 'AscensionQueen');
  app.hook.newGame();
  await app.advance(1500);
  assert.equal(pieceMeshes(app).filter(m => m.userData.t === 'q').length, 2, 'just the two queens of the new game');
});

test('clicks are ignored while the computer is thinking', async t => {
  const app = await bootApp(t);
  await settled(app);
  await play(app, 'e2', 'e4');
  app.click(sq('d2'));
  assert.equal(app.hook.scene.children.filter(c => c.renderOrder === 2 && c.visible).length, 0);
});

test('a victim whose body material the kill replaced has that material freed with it', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.hook.load('4k3/8/8/3p4/8/1B6/8/4K3 w - - 0 1');
  const victim = meshOn(app, 'd5');
  await play(app, 'b3', 'd5');
  assert.equal(app.$('banner').textContent, 'BishopHoly Smite');
  const dissolve = t.mock.method(victim.userData.body.material, 'dispose');
  await app.advance(2600);
  assert.equal(dissolve.mock.callCount(), 1);
});

test('a new game started while a move animates drops that move', async t => {
  const app = await bootApp(t);
  await settled(app);
  app.click(sq('e2'));
  app.click(sq('e4'));
  await app.advance(100);
  app.$('again').click();
  await app.advance(1500);
  assert.equal(app.hook.game.history.length, 0);
  assert.deepEqual(app.engine.requests, []);
  assert.equal(meshOn(app, 'e2').userData.t, 'p');
});
