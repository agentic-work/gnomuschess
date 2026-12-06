// Weapons and props the kill animations hand to pieces (sword, shield, spear, scepter, stone arm).
// kills.js depends on each prop's local axis orientation documented below.
import * as THREE from 'three';

const steel = new THREE.MeshStandardMaterial({ color: '#d8dde6', metalness: 1, roughness: 0.18 });
const gold = new THREE.MeshStandardMaterial({ color: '#e0b04a', metalness: 1, roughness: 0.28 });
const leather = new THREE.MeshStandardMaterial({ color: '#4a2a18', roughness: 0.8 });
const wood = new THREE.MeshStandardMaterial({ color: '#6b4527', roughness: 0.7 });
export const stone = new THREE.MeshStandardMaterial({
  color: '#7d756c', roughness: 0.95, metalness: 0, flatShading: true,
});
const glowMat = c => new THREE.MeshBasicMaterial({ color: c.clone().multiplyScalar(2.5), toneMapped: false });

const mesh = (g, m, cast = true) => { const x = new THREE.Mesh(g, m); x.castShadow = cast; return x; };

// Sword: built along +Y from the grip. Returns { group, tipLocal, baseLocal }.
export function sword(accent) {
  const g = new THREE.Group();
  const shape = new THREE.Shape();
  shape.moveTo(-0.035, 0);
  shape.lineTo(0.035, 0);
  shape.lineTo(0.03, 0.62);
  shape.lineTo(0, 0.72);
  shape.lineTo(-0.03, 0.62);
  shape.closePath();
  const bladeShape = { depth: 0.012, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.006, bevelSegments: 1 };
  const blade = mesh(new THREE.ExtrudeGeometry(shape, bladeShape).translate(0, 0.07, -0.006), steel);
  const fuller = mesh(new THREE.BoxGeometry(0.012, 0.5, 0.022).translate(0, 0.38, 0), glowMat(accent), false);
  const guard = mesh(new THREE.BoxGeometry(0.22, 0.03, 0.05).translate(0, 0.06, 0), gold);
  const grip = mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.13, 8).translate(0, -0.015, 0), leather);
  const pommel = mesh(new THREE.SphereGeometry(0.032, 10, 8).translate(0, -0.09, 0), gold);
  g.add(blade, fuller, guard, grip, pommel);
  return { group: g, tipLocal: new THREE.Vector3(0, 0.79, 0), baseLocal: new THREE.Vector3(0, 0.1, 0) };
}

// Round shield facing +Z.
export function shield(accent) {
  const g = new THREE.Group();
  const face = mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.035, 28).rotateX(Math.PI / 2), wood);
  const rim = mesh(new THREE.TorusGeometry(0.2, 0.018, 8, 28), steel);
  const dome = new THREE.SphereGeometry(0.06, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  const boss = mesh(dome.rotateX(Math.PI / 2).translate(0, 0, 0.018), steel);
  const sigil = mesh(new THREE.TorusGeometry(0.12, 0.008, 6, 28).translate(0, 0, 0.02), glowMat(accent), false);
  g.add(face, rim, boss, sigil);
  return g;
}

// Spear along +Z with the tip at z = 0.55.
export function spear(accent) {
  const g = new THREE.Group();
  const shaft = mesh(new THREE.CylinderGeometry(0.014, 0.014, 1.0, 8).rotateX(Math.PI / 2).translate(0, 0, -0.05),
    wood);
  const head = mesh(new THREE.ConeGeometry(0.04, 0.16, 4).rotateX(Math.PI / 2).translate(0, 0, 0.53), steel);
  const band = mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.04, 8).rotateX(Math.PI / 2).translate(0, 0, 0.44),
    glowMat(accent), false);
  g.add(shaft, head, band);
  return { group: g, tipLocal: new THREE.Vector3(0, 0, 0.6) };
}

// Royal scepter along +Y with a glowing orb on top.
export function scepter(accent) {
  const g = new THREE.Group();
  const rod = mesh(new THREE.CylinderGeometry(0.018, 0.024, 0.7, 10).translate(0, 0.35, 0), gold);
  const crown = mesh(new THREE.TorusGeometry(0.055, 0.014, 8, 20).rotateX(Math.PI / 2).translate(0, 0.72, 0), gold);
  const parts = [rod, crown];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const spike = new THREE.ConeGeometry(0.014, 0.07, 6).translate(Math.cos(a) * 0.055, 0.76, Math.sin(a) * 0.055);
    parts.push(mesh(spike, gold));
  }
  const gem = new THREE.Mesh(new THREE.SphereGeometry(0.05, 16, 12).translate(0, 0.8, 0), glowMat(accent));
  g.add(...parts, gem);
  return { group: g, gem, tipLocal: new THREE.Vector3(0, 0.8, 0) };
}

// A jointed stone arm: shoulder pivot -> upper arm -> elbow pivot -> forearm -> fist, reaching along +Z.
export function stoneArm() {
  const shoulder = new THREE.Group();
  const rock = (r, d = 0) => { const geo = new THREE.DodecahedronGeometry(r, d); return mesh(geo, stone); };
  shoulder.add(rock(0.11));
  const upper = mesh(new THREE.BoxGeometry(0.13, 0.13, 0.42).translate(0, 0, 0.21), stone);
  shoulder.add(upper);
  const elbow = new THREE.Group();
  elbow.position.z = 0.42;
  elbow.add(rock(0.085));
  const fore = mesh(new THREE.BoxGeometry(0.12, 0.12, 0.4).translate(0, 0, 0.2), stone);
  const fist = rock(0.14);
  fist.position.z = 0.46;
  elbow.add(fore, fist);
  shoulder.add(elbow);
  shoulder.rotation.order = 'YXZ';
  return { shoulder, elbow, fist };
}
