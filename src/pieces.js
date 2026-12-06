// Procedural geometry (cached per type) and shared materials for the chess pieces.
// Materials are shared by every piece of a colour: themes recolor them in place, never per mesh.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const ACCENT = { w: new THREE.Color('#ffc65c'), b: new THREE.Color('#b34dff') };

const V = (x, y) => new THREE.Vector2(x, y);
// n + 1 profile points on a circular arc around [cx, cy], from angle a0 to a1.
const arc = ([cx, cy], r, [a0, a1], n = 10) =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + (a1 - a0) * (i / n);
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  });
const BASE = [[0, 0], [0.38, 0], [0.39, 0.035], [0.36, 0.07], [0.37, 0.1], [0.31, 0.13], [0.27, 0.165]];

function lathe(pts) {
  return new THREE.LatheGeometry(pts.map(([x, y]) => V(Math.max(0, x), y)), 40);
}

function merge(parts) {
  // Every part has position, normal and uv; mergeGeometries needs them all indexed alike, so none are.
  const g = mergeGeometries(parts.map(p => (p.index ? p.toNonIndexed() : p)));
  g.computeBoundingBox();
  return g;
}

const at = (g, x, y, z) => g.translate(x, y, z);

function pawn() {
  return lathe([...BASE, [0.22, 0.2], [0.14, 0.36], [0.19, 0.39], [0.19, 0.42], [0.11, 0.45],
    ...arc([0, 0.57], 0.135, [-Math.PI / 2 + 0.6, Math.PI / 2])]);
}

function rook() {
  const body = lathe([
    ...BASE, [0.25, 0.2], [0.21, 0.56], [0.28, 0.6], [0.28, 0.78], [0.2, 0.78], [0.2, 0.7], [0, 0.7],
  ]);
  const teeth = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2, b = new THREE.BoxGeometry(0.11, 0.1, 0.09);
    b.rotateY(-a);
    teeth.push(at(b, Math.cos(a) * 0.235, 0.83, Math.sin(a) * 0.235));
  }
  return merge([body, ...teeth]);
}

function bishop() {
  return lathe([...BASE, [0.22, 0.2], [0.12, 0.54], [0.2, 0.58], [0.2, 0.61], [0.12, 0.64],
    [0.16, 0.7], [0.185, 0.78], [0.165, 0.87], [0.11, 0.95], [0.05, 1.0], [0.035, 1.01],
    ...arc([0, 1.055], 0.05, [-Math.PI / 2 + 0.5, Math.PI / 2], 6)]);
}

function queen() {
  const body = lathe([...BASE, [0.24, 0.2], [0.14, 0.68], [0.24, 0.72], [0.24, 0.76], [0.15, 0.79],
    [0.17, 0.86], [0.26, 1.02], [0.2, 1.03], [0.1, 0.98], [0, 0.99]]);
  const parts = [body];
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    parts.push(at(new THREE.SphereGeometry(0.04, 10, 8), Math.cos(a) * 0.25, 1.05, Math.sin(a) * 0.25));
  }
  parts.push(at(new THREE.SphereGeometry(0.075, 16, 12), 0, 1.08, 0));
  return merge(parts);
}

function king() {
  const body = lathe([...BASE, [0.25, 0.2], [0.15, 0.76], [0.25, 0.8], [0.25, 0.84], [0.16, 0.87],
    [0.19, 0.93], [0.25, 1.1], [0.17, 1.13], [0.06, 1.13], [0, 1.13]]);
  return merge([
    body,
    at(new THREE.BoxGeometry(0.065, 0.28, 0.065), 0, 1.27, 0),
    at(new THREE.BoxGeometry(0.2, 0.065, 0.065), 0, 1.3, 0),
  ]);
}

function knight() {
  const base = lathe([...BASE, [0.26, 0.2], [0.24, 0.24], [0, 0.24]]);
  const s = new THREE.Shape();
  const pts = [[-0.16, 0.2], [0.17, 0.2], [0.11, 0.36], [0.17, 0.48], [0.31, 0.56], [0.34, 0.66], [0.3, 0.72],
    [0.18, 0.8], [0.11, 0.9], [0.05, 0.99], [0.0, 0.89], [-0.12, 0.84], [-0.21, 0.66], [-0.2, 0.42]];
  s.moveTo(...pts[0]);
  pts.slice(1).forEach(p => s.lineTo(...p));
  s.closePath();
  const head = new THREE.ExtrudeGeometry(s, {
    depth: 0.22, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.04, bevelSegments: 3, curveSegments: 4,
  });
  head.translate(0, 0, -0.11);
  head.computeVertexNormals();
  const eyeL = at(new THREE.SphereGeometry(0.025, 8, 6), 0.2, 0.73, 0.155);
  const eyeR = at(new THREE.SphereGeometry(0.025, 8, 6), 0.2, 0.73, -0.155);
  return merge([base, head, eyeL, eyeR]);
}

const BUILDERS = { p: pawn, r: rook, n: knight, b: bishop, q: queen, k: king };
const geoCache = {};
export const pieceGeometry = t => {
  if (!geoCache[t]) { geoCache[t] = BUILDERS[t](); geoCache[t].computeBoundingBox(); }
  return geoCache[t];
};
export const pieceHeight = t => pieceGeometry(t).boundingBox.max.y;

export const MATERIALS = {
  w: new THREE.MeshPhysicalMaterial({
    color: '#cfc2ac', roughness: 0.32, metalness: 0.05, clearcoat: 0.8, clearcoatRoughness: 0.2,
  }),
  b: new THREE.MeshPhysicalMaterial({
    color: '#17121f', roughness: 0.22, metalness: 0.65, clearcoat: 1, clearcoatRoughness: 0.08, emissive: '#1a0630',
    emissiveIntensity: 0.6,
  }),
};
const ringGeo = new THREE.TorusGeometry(0.33, 0.018, 8, 48).rotateX(Math.PI / 2).translate(0, 0.12, 0);
const ringMat = {
  w: new THREE.MeshBasicMaterial({ color: ACCENT.w.clone().multiplyScalar(2.2), toneMapped: false }),
  b: new THREE.MeshBasicMaterial({ color: ACCENT.b.clone().multiplyScalar(2.2), toneMapped: false }),
};

// Recolors shared piece materials and accents in place (no new shader programs per piece).
export function applyPieceTheme(theme) {
  for (const c of ['w', 'b']) {
    const p = theme.pieces[c], m = MATERIALS[c];
    m.color.set(p.color); m.roughness = p.roughness; m.metalness = p.metalness;
    m.clearcoat = p.clearcoat; m.emissive.set(p.emissive); m.emissiveIntensity = p.emissiveIntensity;
    ACCENT[c].set(theme.accent[c]);
    ringMat[c].color.copy(ACCENT[c]).multiplyScalar(theme.ringGlow);
  }
}

export function makePiece(t, c) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(pieceGeometry(t), MATERIALS[c]);
  body.castShadow = true;
  body.receiveShadow = true;
  // Angle knights so their profile reads from the default camera.
  if (t === 'n') body.rotation.y = (c === 'w' ? Math.PI / 2 : -Math.PI / 2) + 0.9;
  const ring = new THREE.Mesh(ringGeo, ringMat[c]);
  g.add(body, ring);
  g.userData = { t, c, body, ring };
  return g;
}
