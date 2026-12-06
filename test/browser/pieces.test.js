// Piece meshes, shared materials and the props the kills hand out (src/pieces.js, src/props.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makePiece, pieceGeometry, pieceHeight, applyPieceTheme, MATERIALS, ACCENT } from '../../src/pieces.js';
import { sword, shield, spear, scepter, stoneArm, stone } from '../../src/props.js';
import { THEMES } from '../../src/themes.js';

const bounds = object => new THREE.Box3().setFromObject(object);

test('a piece is its body plus a colour ring, and remembers its type and colour', () => {
  const piece = makePiece('q', 'b');
  assert.deepEqual(piece.children.map(c => c === piece.userData.body || c === piece.userData.ring), [true, true]);
  assert.deepEqual([piece.userData.t, piece.userData.c], ['q', 'b']);
  assert.equal(piece.userData.body.material.uuid, MATERIALS.b.uuid, 'shared, so themes recolour every piece at once');
  assert.equal(piece.userData.body.castShadow, true);
});

test('geometry is built once per piece type', () => {
  assert.equal(makePiece('r', 'w').userData.body.geometry.uuid, makePiece('r', 'b').userData.body.geometry.uuid);
  assert.equal(pieceGeometry('r').uuid, pieceGeometry('r').uuid);
});

test('pieces stand on the board, the pawn shortest and the king tallest', () => {
  const heights = Object.fromEntries(['p', 'n', 'b', 'r', 'q', 'k'].map(t => [t, pieceHeight(t)]));
  assert.deepEqual(Object.entries(heights).filter(([, h]) => h <= 0.5 || h >= 1.5), []);
  assert.equal(Math.min(...Object.values(heights)), heights.p);
  assert.equal(Math.max(...Object.values(heights)), heights.k);
  assert.equal(pieceGeometry('k').boundingBox.min.y, 0);
});

test('the two sides\' knights are turned half a circle apart, each facing the other side', () => {
  const white = makePiece('n', 'w').userData.body.rotation.y, black = makePiece('n', 'b').userData.body.rotation.y;
  assert.ok(Math.abs(white - black - Math.PI) < 1e-9, `white faces ${white}, black ${black}`);
  assert.equal(makePiece('b', 'w').userData.body.rotation.y, 0);
});

test('a theme recolours the shared materials, the accents and the colour rings in place', () => {
  const ring = makePiece('p', 'w').userData.ring.material;
  for (const theme of [THEMES.volcanic, THEMES.classic]) {
    applyPieceTheme(theme);
    assert.equal(MATERIALS.w.color.getHexString(), theme.pieces.w.color.slice(1));
    assert.equal(MATERIALS.b.emissiveIntensity, theme.pieces.b.emissiveIntensity);
    assert.equal(ACCENT.b.getHexString(), theme.accent.b.slice(1));
    assert.equal(ring.color.equals(ACCENT.w.clone().multiplyScalar(theme.ringGlow)), true);
  }
});

test('each prop\'s reference points are where the kills expect them', () => {
  const blade = sword(ACCENT.w);
  assert.equal(Math.abs(bounds(blade.group).max.y - blade.tipLocal.y) < 0.02, true, 'sword tip at the top');
  assert.ok(blade.baseLocal.y < blade.tipLocal.y, `base ${blade.baseLocal.y}, tip ${blade.tipLocal.y}`);
  const lance = spear(ACCENT.w);
  assert.equal(Math.abs(bounds(lance.group).max.z - lance.tipLocal.z) < 0.02, true, 'spear tip at the front');
  const rod = scepter(ACCENT.b);
  assert.equal(bounds(rod.gem).getCenter(new THREE.Vector3()).distanceTo(rod.tipLocal) < 1e-6, true,
    'the orb flies from the gem');
  assert.equal(bounds(shield(ACCENT.b)).max.z > 0, true, 'the shield faces +Z');
});

test('a stone arm is shoulder -> elbow -> fist along +Z, made of stone, and bends at the elbow', () => {
  const arm = stoneArm();
  assert.equal(arm.elbow.parent.uuid, arm.shoulder.uuid);
  assert.equal(arm.fist.parent.uuid, arm.elbow.uuid);
  assert.equal(arm.elbow.position.z, 0.42);
  assert.equal(arm.shoulder.rotation.order, 'YXZ');
  assert.equal(arm.fist.material.uuid, stone.uuid);
  arm.shoulder.updateMatrixWorld(true);
  const straight = arm.fist.getWorldPosition(new THREE.Vector3());
  arm.elbow.rotation.x = -Math.PI / 2;
  arm.shoulder.updateMatrixWorld(true);
  const raised = arm.fist.getWorldPosition(new THREE.Vector3()).y;
  assert.ok(raised > straight.y, `the fist is at ${raised}, straight at ${straight.y}`);
});
