// Frame-driven tweens and pooled effects (src/fx.js), stepped by hand with a seeded random source.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import * as fx from '../../src/fx.js';
import { fakeDocument, seededRandom, settle } from './support.js';

let scene, light, doc;
beforeEach(() => {
  scene = new THREE.Scene();
  light = new THREE.PointLight();
  doc = { created: 0, createElement: tag => { doc.created++; return fakeDocument().createElement(tag); } };
  fx.initFx({ scene, light, document: doc, rng: seededRandom(1) });
  fx.speed.value = 1;
});

const [sparks, ash, debris] = [0, 1, 2].map(i => () => scene.children[i]);
const alive = points => points.geometry.attributes.alpha.array.filter(a => a > 0).length;
// Pools are ring buffers whose cursor carries on between tests, so live entries are found by state, not by slot.
const liveParticles = points => {
  const { alpha, position } = points.geometry.attributes;
  return [...alpha.array.keys()].filter(i => alpha.array[i] > 0).map(i => position.array[i * 3 + 1]);
};
const liveShards = (mesh = debris()) => Array.from({ length: mesh.count },
  (_, i) => new THREE.Matrix4().fromArray(mesh.instanceMatrix.array, i * 16))
  .map(m => ({ y: new THREE.Vector3().setFromMatrixPosition(m).y, scale: new THREE.Vector3().setFromMatrixScale(m).x }))
  .filter(shard => shard.scale > 0);
const frames = (n, dt = 0.05) => { for (let i = 0; i < n; i++) fx.updateFx(dt); };

test('every easing curve starts at 0 and ends at 1; the back curves overshoot', () => {
  for (const [name, curve] of Object.entries(fx.ease)) {
    assert.equal(Math.abs(curve(0)) < 1e-9, true, `${name}(0)`);
    assert.equal(Math.abs(curve(1) - 1) < 1e-9, true, `${name}(1)`);
  }
  assert.equal(fx.ease.inOutCubic(0.5), 0.5);
  assert.ok(fx.ease.outBack(0.8) > 1, `outBack(0.8) is ${fx.ease.outBack(0.8)}`);
  assert.ok(fx.ease.inBack(0.2) < 0, `inBack(0.2) is ${fx.ease.inBack(0.2)}`);
});

test('a tween advances with frame time through its easing and resolves at the end', async () => {
  const seen = [];
  const done = fx.tween(200, (eased, raw) => seen.push([eased, raw]), fx.ease.inCubic);
  frames(2);
  assert.deepEqual(seen, [[0.25 ** 3, 0.25], [0.5 ** 3, 0.5]]);
  frames(2);
  await done;
  assert.deepEqual(seen.at(-1), [1, 1]);
});

test('the speed multiplier scales every tween; a zero-length tween takes one frame', async () => {
  fx.speed.value = 2;
  let progress = 0;
  fx.tween(200, (_, raw) => { progress = raw; }, fx.ease.linear);
  frames(1);
  assert.equal(progress, 0.5);
  const instant = fx.wait(0);
  frames(1);
  await instant;
});

test('fxActive is true while a tween runs or debris is alive', () => {
  assert.equal(fx.fxActive(), false);
  fx.wait(50);
  assert.equal(fx.fxActive(), true);
  frames(1);
  assert.equal(fx.fxActive(), false);
  fx.shatter(new THREE.Vector3(), { height: 0.5, color: new THREE.Color('red'), count: 3 });
  frames(1);
  assert.equal(fx.fxActive(), true);
  frames(80);
  assert.equal(fx.fxActive(), false);
});

test('a burst spawns its particles in the spark system; they fade out when their life ends', () => {
  fx.burst(new THREE.Vector3(0, 1, 0), new THREE.Color('orange'), 30);
  frames(1);
  assert.equal(alive(sparks()), 30);
  frames(40);
  assert.equal(alive(sparks()), 0);
});

test('dust uses the ash system, and both systems recycle their slots when full', () => {
  fx.dust(new THREE.Vector3(), new THREE.Color('gray'), 3001);
  frames(1);
  assert.equal(alive(ash()), 3000);
  assert.equal(alive(sparks()), 0);
});

test('particles bounce off the board but fall past its edge', () => {
  const down = { vel: [0, -5, 0], color: new THREE.Color('white'), life: 2 };
  fx.spawn({ ...down, pos: { x: 0, y: 0.05, z: 0 } });
  fx.spawn({ ...down, pos: { x: 6, y: 0.05, z: 0 } });
  frames(10);
  const [onBoard, beyond] = liveParticles(sparks());
  assert.equal(onBoard >= 0.02, true, 'on the board');
  assert.equal(beyond < -1, true, 'beyond the frame');
});

test('shatter throws shards that land on the board, shrink at the end of their life and vanish', () => {
  fx.shatter(new THREE.Vector3(0, 0.5, 0), { height: 0.4, color: new THREE.Color('blue'), count: 2,
    impulse: new THREE.Vector3(0, 1, 0), power: 1, chunk: 2 });
  fx.shatter(new THREE.Vector3(9, 0.5, 0), { height: 0.4, color: new THREE.Color('blue'), count: 1 });
  frames(1);
  assert.equal(liveShards().length, 3);
  frames(30);
  const [a, b, offBoard] = liveShards().map(shard => shard.y);
  assert.equal([a, b].every(y => y > 0 && y < 0.2), true, 'resting on the board');
  assert.equal(offBoard < -1, true, 'off the board edge');
  frames(60);
  assert.equal(liveShards().length, 0);
});

test('rings and pillars are pooled: a finished one is reused, overlapping ones get their own mesh', async () => {
  const pos = new THREE.Vector3(1, 0, 2), color = new THREE.Color('gold');
  const meshesBefore = scene.children.length;
  await settle(fx.ring(pos, color));
  await settle(fx.ring(pos, color, { to: 2, dur: 100, y: 0.5 }));
  assert.equal(scene.children.length, meshesBefore + 1);
  const both = Promise.all([fx.ring(pos, color), fx.ring(pos, color)]);
  assert.equal(scene.children.filter(c => c.visible && c.geometry?.type === 'RingGeometry').length, 2);
  await settle(both);
  await settle(fx.pillar(pos, color));
  await settle(fx.pillar(pos, color, { dur: 100, radius: 1, height: 3 }));
  assert.equal(scene.children.filter(c => c.geometry?.type === 'CylinderGeometry').length, 1);
  const glowing = scene.children.filter(c => c.visible && c.material?.blending === THREE.AdditiveBlending && c.isMesh);
  assert.equal(glowing.length, 0);
});

test('bolts, orbs, trails and rune circles leave the scene and free their GPU resources when done', async t => {
  const before = scene.children.length;
  const color = new THREE.Color('cyan');
  const bolt = fx.bolt(new THREE.Vector3(), new THREE.Vector3(0, 3, 0), color);
  const boltMesh = scene.children.at(-1);
  const freed = [boltMesh.geometry, boltMesh.material].map(resource => t.mock.method(resource, 'dispose'));
  const second = fx.bolt(new THREE.Vector3(), new THREE.Vector3(1, 0, 0), color, { dur: 50, radius: 0.1, jag: 0 });
  await settle(Promise.all([bolt, second]));
  const orb = fx.orb(color);
  assert.equal(orb.children.length, 1, 'a halo around the core');
  orb.userData.dispose();
  assert.deepEqual(freed.map(f => f.mock.callCount()), [1, 1]);
  const trail = fx.trail(color, 4);
  trail.push(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0));
  trail.push(new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 1, 0));
  const alpha = scene.children.at(-1).geometry.attributes.alpha.array;
  assert.deepEqual([...alpha].map(a => Math.round(a * 100) / 100), [0.2, 1, 0.15, 0.75, 0, 0, 0, 0]);
  for (let i = 0; i < 5; i++) trail.push(new THREE.Vector3(i, 0, 0), new THREE.Vector3(i, 1, 0));
  await settle(trail.end());
  const circles = [fx.runeCircle(new THREE.Vector3(), color), fx.runeCircle(new THREE.Vector3(), color, 200, 1)];
  await settle(Promise.all(circles));
  assert.equal(doc.created, 1, 'the rune texture is drawn once');
  assert.equal(scene.children.length, before);
});

test('the dissolve material injects its erosion into the standard shader and compiles once for all victims', () => {
  const mat = fx.dissolveMaterial(new THREE.MeshStandardMaterial(), new THREE.Color('white'));
  const shader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <worldpos_vertex>',
    fragmentShader: '#include <common>\n#include <clipping_planes_fragment>\n' +
      '#include <color_fragment>\n#include <emissivemap_fragment>',
  };
  mat.onBeforeCompile(shader);
  assert.deepEqual(Object.keys(shader.uniforms), ['uProgress', 'uEdge', 'uBaseY', 'uHeight', 'uChar']);
  assert.equal(shader.uniforms.uProgress, mat.userData.u.uProgress, 'the same uniform objects the kills animate');
  assert.match(shader.vertexShader, /vWPos = \(modelMatrix/);
  assert.match(shader.fragmentShader, /if \(key < uProgress \* 1\.05\) discard;/);
  assert.match(shader.fragmentShader, /totalEmissiveRadiance \+= uEdge/);
  assert.equal(mat.customProgramCacheKey(), 'dissolve');
});

test('cut materials clip the body and its glowing inner face with one shared plane', () => {
  const { plane, outer, inner } = fx.cutMaterials(new THREE.MeshStandardMaterial(), new THREE.Color('red'));
  assert.deepEqual([outer.clippingPlanes[0], inner.clippingPlanes[0]], [plane, plane]);
  assert.equal(inner.side, THREE.BackSide);
});

test('a flash lights the spot above its position and fades to dark', async () => {
  const done = fx.flash(new THREE.Vector3(1, 0, 2), new THREE.Color('red'), 100, 200);
  frames(1);
  assert.deepEqual(light.position.toArray(), [1, 1, 2]);
  assert.ok(light.intensity > 0, `intensity ${light.intensity}`);
  await settle(done);
  assert.equal(light.intensity, 0);
});

test('effect randomness comes from the injected source', () => {
  fx.initFx({ scene, light, document: doc, rng: () => 0.25 });
  assert.equal(fx.random(), 0.25);
});

test('initialising again moves the pools to the new scene and drops the old scene\'s effects', async () => {
  fx.ring(new THREE.Vector3(), new THREE.Color('red'));
  fx.burst(new THREE.Vector3(), new THREE.Color('red'), 5);
  fx.shatter(new THREE.Vector3(), { height: 1, color: new THREE.Color('red'), count: 4 });
  frames(1);
  const next = new THREE.Scene();
  fx.initFx({ scene: next, light, document: doc, rng: seededRandom(2) });
  assert.equal(fx.fxActive(), false);
  assert.equal(next.children.length, 3);
  assert.equal(alive(next.children[0]), 0);
  assert.equal(liveShards(next.children[2]).length, 0);
  await settle(fx.ring(new THREE.Vector3(), new THREE.Color('red')));
  assert.equal(next.children.length, 4, 'a fresh ring in the new scene');
});
