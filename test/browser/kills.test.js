// Kill animations (src/kills.js): each finishing move's beats, and the state it must leave behind.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { initFx, updateFx, wait } from '../../src/fx.js';
import { capture, glide, pickKill, killOverride, regicide } from '../../src/kills.js';
import { makePiece, MATERIALS, ACCENT } from '../../src/pieces.js';
import { sfx } from '../../src/audio.js';
import { fakeDocument, seededRandom, settle } from './support.js';

let scene;
beforeEach(() => {
  scene = new THREE.Scene();
  initFx({ scene, light: new THREE.PointLight(), document: fakeDocument(), rng: seededRandom(7) });
  killOverride.index = null;
});

// Records the order of every sound effect played during fn.
async function soundsOf(t, fn) {
  const played = [];
  for (const name of Object.keys(sfx)) t.mock.method(sfx, name, () => { played.push(name); });
  await fn();
  return played;
}

function duel(attackerType) {
  const attacker = makePiece(attackerType, 'w'), victim = makePiece('p', 'b');
  attacker.position.set(-0.5, 0, 1.5);
  victim.position.set(1.5, 0, -0.5);
  scene.add(attacker, victim);
  return { attacker, victim, to: victim.position.clone() };
}

const KILLS = [
  ['p', 0, 'Shield & Spear', ['shing', 'whoosh', 'clang', 'whoosh', 'stab', 'shatter']],
  ['n', 0, 'Blade of the Steed', ['hoof', 'hoof', 'shing', 'slice', 'thud', 'crumble', 'hoof']],
  ['n', 1, 'Trample', ['neigh', 'whoosh', 'hoof', 'hoof', 'thud', 'crumble']],
  ['b', 0, 'Holy Smite', ['choir', 'chime', 'boom']],
  ['r', 0, 'Stone Fists', ['rumble', 'rumble', 'whoosh', 'thud', 'crumble', 'rumble']],
  ['q', 0, 'Disintegrate', ['charge', 'zap', 'sizzle', 'crumble']],
  ['k', 0, 'Scepter of Judgment', ['chime', 'charge', 'fire', 'boom', 'shatter']],
];

for (const [type, index, name, beats] of KILLS) {
  test(`${name}: plays its beats in order and leaves the attacker at rest on the target, the victim gone`, async t => {
    killOverride.index = index;
    const kill = pickKill(type);
    assert.equal(kill.name, name);
    const { attacker, victim, to } = duel(type);
    const shakes = [];
    const sounds = await soundsOf(t, () => settle(capture(kill, { attacker, victim, to, shake: a => shakes.push(a) })));
    assert.deepEqual(sounds, beats);
    assert.ok(shakes.length > 0 && shakes.every(a => a > 0), 'the camera shakes on impact');
    assert.deepEqual(attacker.position.toArray(), to.toArray());
    assert.equal(attacker.rotation.equals(new THREE.Euler()), true, 'upright and facing forward');
    assert.equal(attacker.quaternion.equals(new THREE.Quaternion()), true);
    assert.deepEqual(attacker.scale.toArray(), [1, 1, 1]);
    const { body, ring } = attacker.userData;
    assert.deepEqual(attacker.children.map(c => c === body || c === ring), [true, true], 'props are gone');
    assert.equal(victim.visible, false);
    await settle(wait(1000));
    const leftovers = scene.children
      .filter(c => c !== attacker && c !== victim && c.visible && c.isMesh && !c.isInstancedMesh);
    assert.deepEqual(leftovers.map(c => c.type), [], 'trailing rings and flashes fade within a second');
    const halves = scene.children.filter(c => c.isGroup && c !== attacker && c !== victim);
    assert.deepEqual(halves, [], 'cut halves are removed');
  });
}

test('capture puts the attacker at rest on the target whatever pose the kill ends in', async () => {
  const { attacker, victim, to } = duel('q');
  const askew = {
    name: 'askew',
    run: ({ attacker: a }) => {
      a.position.set(9, 9, 9);
      a.rotation.set(1, 2, 3);
      a.scale.setScalar(3);
      return Promise.resolve();
    },
  };
  await capture(askew, { attacker, victim, to, shake() {} });
  assert.deepEqual(attacker.position.toArray(), to.toArray());
  assert.equal(attacker.quaternion.equals(new THREE.Quaternion()), true);
  assert.deepEqual(attacker.scale.toArray(), [1, 1, 1]);
});

test('pickKill chooses at random among a piece\'s kills, and an override index forces one', () => {
  initFx({ scene, light: new THREE.PointLight(), document: fakeDocument(), rng: () => 0.99 });
  assert.equal(pickKill('n').name, 'Trample');
  initFx({ scene, light: new THREE.PointLight(), document: fakeDocument(), rng: () => 0 });
  assert.equal(pickKill('n').name, 'Blade of the Steed');
  killOverride.index = 1;
  assert.equal(pickKill('n').name, 'Trample');
  assert.equal(pickKill('q').name, 'Disintegrate', 'out of range falls back to the first');
});

test('glide moves along an arc that peaks halfway and lands exactly on the target', async () => {
  const piece = new THREE.Object3D();
  const heights = [];
  const done = glide(piece, new THREE.Vector3(2, 0, 0), 400, 1);
  for (let i = 0; i < 4; i++) {
    updateFx(0.1);
    heights.push(piece.position.y);
  }
  await done;
  assert.equal(heights[1] > heights[0] && heights[1] > heights[2], true, 'highest in the middle');
  assert.ok(piece.position.distanceTo(new THREE.Vector3(2, 0, 0)) < 1e-9,
    `the piece is at ${piece.position.toArray()}`);
});

for (const [loser, winner] of [['b', 'w'], ['w', 'b']]) {
  const side = loser === 'w' ? 'White' : 'Black';
  test(`regicide: a beaten ${side} king glows in the winner's colour, topples and explodes`, async t => {
    const king = makePiece('k', loser);
    scene.add(king);
    const shakes = [];
    const sounds = await soundsOf(t, () => settle(regicide(king, a => shakes.push(a))));
    assert.deepEqual(sounds, ['rumble', 'gong', 'boom']);
    assert.deepEqual(shakes, [0.7]);
    assert.equal(king.visible, false);
    const glow = king.userData.body.material;
    assert.notEqual(glow.uuid, MATERIALS[loser].uuid, 'a glowing clone, not the shared material');
    assert.equal(glow.emissive.equals(ACCENT[winner]), true);
    assert.equal(glow.emissiveIntensity, 4);
    assert.ok(king.rotation.z > 1.4, `the king leans ${king.rotation.z}`);
  });
}
