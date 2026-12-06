// The 3D world (src/scene.js) on a recording renderer: board geometry, themes, camera fit, shake and resolution.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createScene, squarePos, fitFov } from '../../src/scene.js';
import { THEMES, BOARD_COLORS } from '../../src/themes.js';
import { MATERIALS, ACCENT } from '../../src/pieces.js';
import { browserWindow, FakeRenderer, seededRandom } from './support.js';

function world({ devicePixelRatio = 1, width = 1000, height = 800 } = {}) {
  const window = browserWindow();
  Object.defineProperty(window, 'devicePixelRatio', { value: devicePixelRatio, configurable: true });
  window.happyDOM.setWindowSize({ width, height });
  const renderer = new FakeRenderer();
  const S = createScene(window.document.getElementById('c'), { renderer, view: window, rng: seededRandom(3) });
  return { window, renderer, S };
}

const isGreen = c => c.g > c.r && c.g > c.b;

test('squares map to board coordinates with a1 near-left and h8 far-right of White', () => {
  assert.deepEqual(squarePos(0).toArray(), [-3.5, 0, 3.5]);
  assert.deepEqual(squarePos(7).toArray(), [3.5, 0, 3.5]);
  assert.deepEqual(squarePos(63, 0.2).toArray(), [3.5, 0.2, -3.5]);
});

test('each tile instance sits on its own square, so a tile hit\'s instanceId is the square', () => {
  const { S } = world();
  const m = new THREE.Matrix4();
  for (const s of [0, 27, 63]) {
    S.tiles.getMatrixAt(s, m);
    assert.deepEqual(new THREE.Vector3().setFromMatrixPosition(m).toArray(), squarePos(s).toArray());
  }
});

test('every theme restyles the scene, shows exactly its own environment and recolours the shared piece materials',
  () => {
  const { S, renderer } = world();
  const environments = () => S.scene.children.filter(c => c.isGroup && c.visible).length;
  for (const theme of Object.values(THEMES)) {
    renderer.shadowMap.needsUpdate = false;
    S.applyTheme(theme);
    assert.equal(S.scene.background.getHexString(), theme.background.slice(1), theme.name);
    assert.equal(S.scene.fog.density, theme.fog);
    assert.equal(environments(), 1);
    assert.equal(MATERIALS.b.color.getHexString(), theme.pieces.b.color.slice(1));
    assert.equal(ACCENT.w.getHexString(), theme.accent.w.slice(1));
    assert.equal(renderer.shadowMap.needsUpdate, true, 'shadows are redrawn for the new look');
  }
});

test('tiles alternate light and dark with a1 dark, in the theme colours unless a board scheme overrides them', () => {
  const { S } = world();
  S.setBoardScheme('tournament');
  assert.equal(S.baseColors[0].getHex(), 0xffffff, 'nothing is painted before a theme exists');
  S.applyTheme(THEMES.classic);
  const [a1, b1] = [S.baseColors[0], S.baseColors[1]];
  assert.equal(isGreen(a1), true);
  assert.equal(a1.getHSL({}).l < b1.getHSL({}).l, true, 'a1 is the dark square');
  S.setBoardScheme('theme');
  assert.equal(isGreen(S.baseColors[0]), false);
  const hue = S.baseColors[0].getHSL({}).h, themeHue = new THREE.Color(THEMES.classic.tiles.dark).getHSL({}).h;
  assert.ok(Math.abs(hue - themeHue) < 0.02, `tile hue ${hue}, theme hue ${themeHue}`);
  assert.equal(Object.keys(BOARD_COLORS).includes('tournament'), true);
});

test('square shading is the same on every load', () => {
  const first = world().S, second = world().S;
  first.applyTheme(THEMES.arcane);
  second.applyTheme(THEMES.arcane);
  assert.deepEqual(first.baseColors.map(c => c.getHex()), second.baseColors.map(c => c.getHex()));
});

test('the vertical field of view widens on narrow screens so the board still fits across', () => {
  assert.equal(fitFov(1.6), 42);
  assert.equal(fitFov(1.25), 42);
  assert.ok(fitFov(0.5) > 80, `fitFov(0.5) is ${fitFov(0.5)}`);
  const { window, S } = world({ width: 1000, height: 800 });
  assert.equal(S.camera.fov, 42);
  window.happyDOM.setWindowSize({ width: 400, height: 800 });
  window.dispatchEvent(new window.Event('resize'));
  assert.equal(S.camera.aspect, 0.5);
  assert.equal(S.camera.fov, fitFov(0.5));
});

test('camera shake jolts the rendered view, decays, and never moves the camera the controls see', t => {
  const { S, renderer } = world();
  const seen = [];
  t.mock.method(renderer, 'render', (_, camera) => { if (camera === S.camera) seen.push(camera.position.clone()); });
  const rest = S.camera.position.clone();
  S.render(0.016, 0);
  S.shake(0.3);
  S.shake(0.1);
  for (let i = 0; i < 200; i++) S.render(0.05, i * 0.05);
  assert.equal(seen[0].distanceTo(rest) < 1e-3, true, 'still before the shake');
  assert.equal(seen[1].distanceTo(rest) > 0.01, true, 'jolted');
  assert.equal(seen.at(-1).distanceTo(rest) < 1e-3, true, 'settled');
  assert.ok(S.camera.position.distanceTo(rest) < 1e-2, `the camera is ${S.camera.position.distanceTo(rest)} from rest`);
});

test('the volcano world animates its floating rocks each frame', () => {
  const { S } = world();
  S.applyTheme(THEMES.volcanic);
  const rocks = S.scene.children.find(c => c.isGroup && c.visible).children.find(c => c.isInstancedMesh);
  const before = rocks.instanceMatrix.array.slice();
  S.render(0.05, 3);
  assert.notDeepEqual([...rocks.instanceMatrix.array], [...before]);
});

test('resolution steps down while the frame rate stays under 45, never below 1x, and the rate is reported every 2 s',
  () => {
  const { S, renderer } = world({ devicePixelRatio: 3 });
  assert.equal(renderer.getPixelRatio(), 2, 'capped at 2x');
  S.applyTheme(THEMES.arcane);
  const reports = [];
  for (let i = 0; i < 120; i++) {
    const fps = S.render(0.1, i * 0.1);
    if (fps !== undefined) reports.push([Math.round(fps), renderer.getPixelRatio()]);
  }
  assert.deepEqual(reports[0], [10, 1.5]);
  assert.ok(reports.length >= 5, `${reports.length} reports`);
  assert.deepEqual(reports.slice(1).filter(([fps, ratio]) => fps !== 10 || ratio !== 1), []);
  for (let i = 0; i < 41; i++) S.render(0.016, i);
  assert.equal(renderer.getPixelRatio(), 1);
});

test('a fast frame rate keeps full resolution', () => {
  const { S, renderer } = world({ devicePixelRatio: 2 });
  for (let i = 0; i < 130; i++) S.render(0.016, i * 0.016);
  assert.equal(renderer.getPixelRatio(), 2);
});
