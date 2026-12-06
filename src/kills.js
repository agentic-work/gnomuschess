// Cinematic capture animations per attacking piece type, plus the checkmate finale.
// Each kill must leave the attacker on its target square at rest (capture() resets transform).
import * as THREE from 'three';
import {
  tween, wait, ease, burst, dust, shatter, ring, pillar, bolt, flash, spawn, spawnAsh, orb, trail, runeCircle,
  dissolveMaterial, cutMaterials, random,
} from './fx.js';
import { ACCENT, MATERIALS, pieceHeight } from './pieces.js';
import { sword, shield, spear, scepter, stoneArm, stone } from './props.js';
import { sfx } from './audio.js';

const UP = new THREE.Vector3(0, 1, 0);
const WHITE = new THREE.Color('#ffffff');
const ASH = [new THREE.Color('#2b2826'), new THREE.Color('#4a4542'), new THREE.Color('#1a1817')];
const EMBER = new THREE.Color('#ff7a2a');
const shardColor = c => MATERIALS[c].color;

// ---------- helpers ----------
export function glide(obj, to, dur, arc) {
  const from = obj.position.clone();
  return tween(dur, t => {
    obj.position.lerpVectors(from, to, t);
    obj.position.y = THREE.MathUtils.lerp(from.y, to.y, t) + Math.sin(Math.PI * t) * arc;
  }, ease.inOutCubic);
}
// Uniform in [-spread / 2, spread / 2).
const jitter = spread => (random() - 0.5) * spread;
const heading = (from, to) => new THREE.Vector3().subVectors(to, from).setY(0).normalize();
const sideOf = dir => new THREE.Vector3(dir.z, 0, -dir.x);
const world = (obj, local) => { obj.updateWorldMatrix(true, false); return obj.localToWorld(local.clone()); };

// A child frame of the attacker whose +Z points at the target.
function rig(attacker, target) {
  const r = new THREE.Group();
  const d = heading(attacker.position, target);
  r.rotation.y = Math.atan2(d.x, d.z);
  attacker.add(r);
  return r;
}
const pop = (obj, on = true, dur = 220) =>
  tween(dur, t => obj.scale.setScalar(Math.max(0.001, on ? t : 1 - t)), on ? ease.outBack : ease.inCubic);
function dispose(obj) {
  obj.parent?.remove(obj);
  obj.traverse(o => {
    if (o.geometry) o.geometry.dispose();
    if (o.material?.type === 'MeshBasicMaterial') o.material.dispose();
  });
}

// options: impulse, power, count and chunk, as for shatter().
function explode(victim, options) {
  const { c, t } = victim.userData;
  victim.visible = false;
  shatter(victim.position, { height: pieceHeight(t), color: shardColor(c), ...options });
  burst(victim.position.clone().setY(victim.position.y + 0.5), ACCENT[c], 40, { speed: 2.5 });
}

function glowUp(victim, color) {
  const body = victim.userData.body;
  body.material = body.material.clone();
  body.material.emissive = color.clone();
  return t => { body.material.emissiveIntensity = t * 4; };
}

function useDissolve(victim, edge) {
  const body = victim.userData.body;
  body.material = dissolveMaterial(MATERIALS[victim.userData.c], edge);
  const u = body.material.userData.u;
  u.uHeight.value = pieceHeight(victim.userData.t) * victim.scale.y;
  return u;
}

// Splits the victim along a world-space plane into two clipped halves with glowing cut faces.
function split(victim, normal, point, glow) {
  victim.updateWorldMatrix(true, true);
  const body = victim.userData.body, base = MATERIALS[victim.userData.c];
  const halves = [normal, normal.clone().negate()].map(n => {
    const { plane, outer, inner } = cutMaterials(base, glow);
    const g = new THREE.Group();
    g.position.copy(victim.position); g.quaternion.copy(victim.quaternion); g.scale.copy(victim.scale);
    for (const m of [outer, inner]) {
      const mesh = new THREE.Mesh(body.geometry, m);
      mesh.rotation.copy(body.rotation);
      mesh.castShadow = m === outer;
      g.add(mesh);
    }
    victim.parent.add(g);
    g.updateWorldMatrix(true, true);
    const worldPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, point);
    const local = worldPlane.clone().applyMatrix4(g.matrixWorld.clone().invert());
    const sync = () => { g.updateWorldMatrix(true, false); plane.copy(local).applyMatrix4(g.matrixWorld); };
    sync();
    return { g, sync, dispose: () => { g.parent?.remove(g); outer.dispose(); inner.dispose(); } };
  });
  victim.visible = false;
  return halves;
}

// ---------- finishing moves ----------
const KILLS = {
  // Pawn: shield bash, spear thrust, impale and lift.
  p: [{ name: 'Shield & Spear', async run({ attacker, victim, to, accent, shake }) {
    const dir = heading(attacker.position, victim.position);
    const stand = victim.position.clone().addScaledVector(dir, -0.78).setY(0);
    const r = rig(attacker, victim.position);
    const sh = shield(accent), sp = spear(accent);
    sh.position.set(-0.22, 0.42, 0.16); sh.rotation.y = 0.35;
    sp.group.position.set(0.2, 0.44, -0.3);
    r.add(sh, sp.group);
    sh.scale.setScalar(0.001); sp.group.scale.setScalar(0.001);
    sfx.shing();
    await Promise.all([pop(sh), pop(sp.group), glide(attacker, stand, 320, 0.12)]);
    // Shield bash.
    sfx.whoosh(0.15);
    const a0 = attacker.position.clone(), a1 = a0.clone().addScaledVector(dir, 0.18);
    await tween(110, t => attacker.position.lerpVectors(a0, a1, t), ease.inCubic);
    sfx.clang(); shake(0.12);
    burst(world(sh, new THREE.Vector3(0, 0, 0.05)), WHITE, 30, { speed: 3, up: 0.5, size: 0.05 });
    const v0 = victim.position.clone(), axis = sideOf(dir);
    await tween(150, t => {
      victim.position.copy(v0).addScaledVector(dir, 0.12 * t);
      victim.quaternion.setFromAxisAngle(axis, -0.3 * t);
      attacker.position.lerpVectors(a1, a0, t);
    }, ease.outCubic);
    // Spear wind-up and thrust.
    await tween(120, t => { sp.group.position.z = -0.3 - 0.12 * t; }, ease.outCubic);
    sfx.whoosh(0.1);
    await tween(80, t => { sp.group.position.z = -0.42 + 0.82 * t; }, ease.inCubic);
    sfx.stab(); shake(0.2);
    flash(victim.position, accent, 30, 300);
    const hit = world(sp.group, sp.tipLocal);
    burst(hit, accent, 40, { speed: 3.5, up: 0.6 });
    shatter(hit, {
      height: 0.1, color: shardColor(victim.userData.c), count: 12, impulse: dir.clone().multiplyScalar(2), power: 1.5,
      chunk: 0.7,
    });
    // Lift the impaled piece on the spear.
    const off = victim.position.clone().sub(hit);
    await tween(380, t => {
      sp.group.rotation.x = -0.75 * t;
      victim.position.copy(world(sp.group, sp.tipLocal.clone().setZ(0.38))).add(off);
      victim.quaternion.setFromAxisAngle(axis, -0.3 - t * 0.4);
    }, ease.outCubic);
    await wait(120);
    sfx.shatter();
    explode(victim, { impulse: new THREE.Vector3(0, 2, 0).addScaledVector(dir, 1.5), power: 3, count: 55 });
    await Promise.all([pop(sh, false), pop(sp.group, false)]);
    dispose(r);
    await glide(attacker, to, 260, 0.1);
  } }],

  n: [
    // Knight draws a sword and cleaves the piece in two.
    { name: 'Blade of the Steed', async run({ attacker, victim, to, accent, shake }) {
      const dir = heading(attacker.position, victim.position), side = sideOf(dir);
      const stand = victim.position.clone().addScaledVector(dir, -0.9).setY(0);
      sfx.hoof();
      await glide(attacker, stand, 420, 0.7);
      sfx.hoof();
      const r = rig(attacker, victim.position);
      const pivot = new THREE.Group();
      pivot.position.set(0.24, 0.78, 0);
      pivot.rotation.order = 'ZXY';
      const sw = sword(accent);
      pivot.add(sw.group);
      r.add(pivot);
      pivot.rotation.set(Math.PI, 0, 0);
      sw.group.scale.setScalar(0.001);
      sfx.shing();
      const swing = t => { pivot.rotation.x = Math.PI - (Math.PI + 0.45) * t; pivot.rotation.z = -0.55 * t; };
      await Promise.all([pop(sw.group, true, 260), tween(380, swing, ease.inOutCubic)]);
      await wait(140);
      const tr = trail(accent);
      sfx.slice();
      let cut = null;
      const h = pieceHeight(victim.userData.t);
      await tween(190, t => {
        pivot.rotation.x = -0.45 + 2.35 * t;
        pivot.rotation.z = -0.55 + 1.35 * t;
        tr.push(world(sw.group, sw.baseLocal), world(sw.group, sw.tipLocal));
        if (!cut && t > 0.55) {
          const n = side.clone().multiplyScalar(-0.62).add(UP.clone().multiplyScalar(0.78)).normalize();
          cut = { n, halves: split(victim, n, victim.position.clone().setY(victim.position.y + h * 0.5), EMBER) };
          burst(victim.position.clone().setY(h * 0.5), EMBER, 50, { speed: 3, up: 0.4, size: 0.06 });
        }
      }, ease.inCubic);
      shake(0.25);
      flash(victim.position, accent, 35, 400);
      tr.end(350);
      await wait(160); // hit-stop: the cut hangs for a beat
      const [top, bottom] = cut.halves;
      const slope = cut.n.clone().multiplyScalar(cut.n.dot(UP)).sub(UP).normalize();
      const p0 = top.g.position.clone(), q0 = top.g.quaternion.clone(), tilt = new THREE.Quaternion();
      const tiltAxis = new THREE.Vector3().crossVectors(UP, slope).normalize();
      await tween(320, t => {
        top.g.position.copy(p0).addScaledVector(slope, 0.28 * t);
        top.sync();
        bottom.sync();
      }, ease.inCubic);
      const p1 = top.g.position.clone();
      await tween(380, t => {
        top.g.position.copy(p1).addScaledVector(slope, 0.25 * t);
        top.g.position.y = p1.y - (p1.y - 0.05) * t * t - h * 0.35 * t;
        top.g.quaternion.copy(q0).premultiply(tilt.setFromAxisAngle(tiltAxis, 1.3 * t));
        top.sync();
      }, ease.linear);
      sfx.thud(0.5);
      dust(top.g.position, ASH[1], 14);
      Promise.all([pop(sw.group, false), wait(200)]).then(() => { dispose(r); });
      await wait(260);
      sfx.crumble();
      for (const half of cut.halves) {
        const at = half.g.position.clone().setY(Math.max(0, half.g.position.y));
        shatter(at, { height: h * 0.5, color: shardColor(victim.userData.c), count: 26, power: 1.6 });
        half.dispose();
      }
      await glide(attacker, to, 420, 0.6);
      sfx.hoof();
    } },
    // Knight rears up and tramples the piece to rubble.
    { name: 'Trample', async run({ attacker, victim, to, accent, shake }) {
      const dir = heading(attacker.position, victim.position), side = sideOf(dir);
      const q0 = attacker.quaternion.clone(), rear = new THREE.Quaternion().setFromAxisAngle(side, 0.55);
      sfx.neigh();
      await tween(320, t => attacker.quaternion.copy(q0).slerp(rear, t), ease.outCubic);
      const from = attacker.position.clone();
      sfx.whoosh(0.4);
      await tween(480, t => {
        attacker.position.lerpVectors(from, to, t);
        attacker.position.y = Math.sin(Math.PI * t) * 2.2 + t * 0.35;
        attacker.quaternion.copy(rear).slerp(q0, t);
      }, ease.inOutCubic);
      // First stomp: cracks.
      sfx.hoof(); shake(0.2);
      await tween(70, t => {
        attacker.position.y = 0.35 * (1 - t);
        victim.scale.set(1 + t * 0.15, 1 - t * 0.25, 1 + t * 0.15);
      }, ease.inCubic);
      shatter(victim.position, {
        height: 0.3, color: shardColor(victim.userData.c), count: 10, power: 1.5, chunk: 0.6,
      });
      dust(to, ASH[1], 14);
      await tween(180, t => {
        attacker.position.y = Math.sin(t * Math.PI) * 0.5;
        attacker.quaternion.copy(q0).slerp(rear, Math.sin(t * Math.PI) * 0.6);
      }, ease.outCubic);
      // Second stomp: obliterated.
      sfx.hoof(); sfx.thud(1); sfx.crumble(); shake(0.45);
      ring(to, accent, { to: 3.2, dur: 650 });
      flash(to, accent, 45, 450);
      explode(victim, { power: 4.5, count: 60, chunk: 1.8 });
      dust(to, ASH[1], 40);
      attacker.quaternion.copy(q0);
      await tween(260, t => {
        const bulge = Math.sin(t * Math.PI) * 0.15;
        attacker.scale.set(1 + bulge, 1 - bulge, 1 + bulge);
      });
    } },
  ],

  // Bishop: halo, rune circle, divine rays; the victim burns away into light.
  b: [{ name: 'Holy Smite', async run({ attacker, victim, to, accent, shake }) {
    const dir = heading(attacker.position, victim.position);
    const stand = victim.position.clone().addScaledVector(dir, -1.1).setY(0.3);
    await glide(attacker, stand, 400, 0.25);
    const halo = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.02, 8, 32).rotateX(Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: accent.clone().multiplyScalar(3), toneMapped: false }));
    halo.position.y = 1.25;
    halo.scale.setScalar(0.001);
    attacker.add(halo);
    sfx.choir(1.8);
    pop(halo, true, 300);
    runeCircle(victim.position, accent, 1900, 1.7);
    await wait(350);
    for (let i = 0; i < 4; i++) {
      const p = victim.position.clone().add(new THREE.Vector3(jitter(0.3), 0.5, jitter(0.3)));
      bolt(p.clone().setY(9), p, accent, { dur: 260, radius: 0.02, jag: 0.05 });
      await wait(70);
    }
    sfx.chime(); sfx.boom(); shake(0.2);
    pillar(victim.position, accent, { dur: 1200 });
    flash(victim.position, accent, 45, 1100);
    const u = useDissolve(victim, WHITE.clone().lerp(accent, 0.4));
    const v0 = victim.position.clone(), h = u.uHeight.value;
    await tween(1100, t => {
      halo.rotation.y = t * 8;
      victim.position.y = v0.y + t * 0.6;
      victim.rotation.y = t * 3;
      u.uBaseY.value = victim.position.y;
      u.uProgress.value = t;
      const y = victim.position.y + h * (1 - t);
      for (let k = 0; k < 2; k++) {
        spawn({ pos: new THREE.Vector3(victim.position.x + jitter(0.4), y, victim.position.z + jitter(0.4)),
          vel: [0, 2 + random() * 2.5, 0], color: random() < 0.5 ? WHITE : accent, size: 0.09, life: 1, drag: 0.4 });
      }
    }, ease.inOutCubic);
    victim.visible = false;
    burst(victim.position, accent, 70, { speed: 3, up: 1, gravity: 1 });
    ring(to, accent, { to: 2.2, dur: 500 });
    await pop(halo, false, 200);
    dispose(halo);
    await glide(attacker, to, 320, 0.05);
  } }],

  // Rook: sprouts stone arms, raises them overhead and crushes the victim flat.
  r: [{ name: 'Stone Fists', async run({ attacker, victim, to, accent, shake }) {
    const dir = heading(attacker.position, victim.position);
    const stand = victim.position.clone().addScaledVector(dir, -0.95).setY(0);
    sfx.rumble(0.5);
    await glide(attacker, stand, 380, 0.08);
    const r = rig(attacker, victim.position);
    const arms = [-1, 1].map(s => {
      const a = stoneArm();
      a.shoulder.position.set(0.3 * s, 0.62, 0);
      a.shoulder.rotation.y = -0.33 * s;
      a.shoulder.rotation.x = 0.9;
      a.shoulder.scale.setScalar(0.001);
      r.add(a.shoulder);
      return a;
    });
    sfx.rumble(0.7); shake(0.08);
    for (const a of arms) dust(world(a.shoulder, new THREE.Vector3()), stone.color, 12, { speed: 1 });
    await Promise.all(arms.map(a => pop(a.shoulder, true, 380)));
    // Raise overhead.
    sfx.whoosh(0.45);
    await tween(460, t => arms.forEach(a => {
      a.shoulder.rotation.x = 0.9 - 3.2 * t;
      a.elbow.rotation.x = -0.7 * t;
    }), ease.inOutCubic);
    await wait(140);
    // Slam.
    await tween(140, t => arms.forEach(a => {
      a.shoulder.rotation.x = -2.3 + 2.5 * t;
      a.elbow.rotation.x = -0.7 + 0.7 * t;
    }), ease.inQuart);
    sfx.thud(1.3); sfx.crumble(); shake(0.6);
    flash(victim.position, accent, 70, 600);
    ring(victim.position, accent, { to: 4.2, dur: 800 });
    ring(victim.position, WHITE, { to: 2, dur: 400 });
    await tween(70, t => victim.scale.set(1 + 0.5 * t, 1 - 0.8 * t, 1 + 0.5 * t), ease.outCubic);
    explode(victim, { impulse: new THREE.Vector3(0, 0.6, 0), power: 3.8, count: 70, chunk: 1.3 });
    shatter(victim.position, { height: 0.2, color: stone.color, count: 22, power: 2.5, chunk: 1.4 });
    dust(victim.position, stone.color, 50, { speed: 3 });
    await wait(260);
    sfx.rumble(0.4);
    await Promise.all(arms.map(a => pop(a.shoulder, false, 300)));
    dispose(r);
    await glide(attacker, to, 340, 0.08);
  } }],

  // Queen: levitates and fires a disintegration ray; the victim chars and crumbles to ash.
  q: [{ name: 'Disintegrate', async run({ attacker, victim, to, accent, shake }) {
    const from = attacker.position.clone(), lift = from.clone().setY(0.6);
    sfx.charge(0.6);
    await tween(360, t => {
      attacker.position.lerpVectors(from, lift, t);
      attacker.rotation.y = t * Math.PI * 2;
    }, ease.outCubic);
    const tip = () => attacker.position.clone().setY(attacker.position.y + 1.1);
    for (let i = 0; i < 40; i++) {
      const p = tip().add(new THREE.Vector3(jitter(1.6), jitter(1.6), jitter(1.6)));
      const v = tip().sub(p).multiplyScalar(2.2);
      spawn({ pos: p, vel: [v.x, v.y, v.z], color: accent, size: 0.07, life: 0.45, drag: 0 });
    }
    await wait(300);
    const u = useDissolve(victim, EMBER);
    const v0 = victim.position.clone(), h = u.uHeight.value;
    u.uBaseY.value = v0.y;
    sfx.zap(); sfx.sizzle(1.5); shake(0.12);
    let last = -1;
    await tween(1400, (t, raw) => {
      const step = Math.floor(raw * 20);
      if (step !== last) {
        last = step;
        const target = victim.position.clone().setY(v0.y + h * (0.9 - 0.7 * t));
        bolt(tip(), target, accent, { dur: 90, radius: 0.035, jag: 0.06 });
        bolt(tip(), target, WHITE, { dur: 70, radius: 0.012, jag: 0.04 });
        flash(target, accent, 18, 120);
      }
      u.uChar.value = Math.min(1, raw * 3);
      u.uProgress.value = t;
      victim.position.x = v0.x + jitter(0.03);
      const y = v0.y + h * (1 - t);
      for (let k = 0; k < 4; k++) {
        spawnAsh({ pos: new THREE.Vector3(v0.x + jitter(0.45), y, v0.z + jitter(0.45)),
          vel: [jitter(0.4), -0.3 - random() * 0.5, jitter(0.4)],
          color: ASH[k % 3], size: 0.08 + random() * 0.06, life: 2.4, gravity: -0.6, drag: 1.5 });
      }
      if (random() < 0.6) {
        spawn({ pos: new THREE.Vector3(v0.x + jitter(0.4), y, v0.z + jitter(0.4)),
          vel: [jitter(1), 1 + random(), jitter(1)], color: EMBER, size: 0.05, life: 0.8, drag: 1 });
      }
    }, ease.inOutCubic);
    victim.visible = false;
    sfx.crumble();
    dust(v0, ASH[0], 50, { speed: 1.4, up: 0.6 });
    await tween(300, t => { attacker.rotation.y = Math.PI * 2 * (1 - t); }, ease.outCubic);
    attacker.rotation.y = 0;
    await glide(attacker, to, 380, 0.1);
  } }],

  // King: summons a scepter, charges the orb, and blasts the victim off the board.
  k: [{ name: 'Scepter of Judgment', async run({ attacker, victim, to, accent, shake }) {
    const dir = heading(attacker.position, victim.position);
    const r = rig(attacker, victim.position);
    const sc = scepter(accent);
    sc.group.position.set(0.3, 0.05, 0.05);
    sc.group.scale.setScalar(0.001);
    r.add(sc.group);
    sfx.chime();
    await Promise.all([
      pop(sc.group, true, 300),
      tween(300, t => { sc.group.position.y = 0.05 + 0.35 * t; }, ease.outCubic),
    ]);
    await tween(280, t => { sc.group.rotation.x = 0.7 * t; attacker.position.y = 0.15 * t; }, ease.outCubic);
    sfx.charge(0.8);
    await tween(800, t => {
      sc.gem.scale.setScalar(1 + t * 1.8);
      const g = world(sc.group, sc.tipLocal);
      const a = random() * Math.PI * 2, rr = 0.7;
      const p = g.clone().add(new THREE.Vector3(Math.cos(a) * rr, jitter(rr), Math.sin(a) * rr));
      const v = g.clone().sub(p).multiplyScalar(2.5);
      spawn({ pos: p, vel: [v.x, v.y, v.z], color: accent, size: 0.07, life: 0.4, drag: 0 });
    }, ease.inCubic);
    const start = world(sc.group, sc.tipLocal), target = victim.position.clone().setY(victim.position.y + 0.55);
    sc.gem.scale.setScalar(1);
    const o = orb(accent, 0.13);
    o.position.copy(start);
    sfx.fire();
    await tween(300, t => {
      o.position.lerpVectors(start, target, t);
      o.position.y += Math.sin(t * Math.PI) * 0.35;
      spawn({ pos: o.position.clone(), vel: [0, 0, 0], color: accent, size: 0.14, life: 0.45 });
    }, ease.inCubic);
    o.userData.dispose();
    sfx.boom(); shake(0.5);
    flash(target, accent, 90, 700);
    ring(victim.position, accent, { to: 4.5, dur: 900 });
    ring(victim.position, WHITE, { to: 2.5, dur: 500, y: 0.5 });
    burst(target, accent, 100, { speed: 5, up: 0.8 });
    burst(target, WHITE, 40, { speed: 6, size: 0.05 });
    const v0 = victim.position.clone(), vel = dir.clone().multiplyScalar(7).setY(6);
    const spin = new THREE.Vector3(10, 4, 12);
    tween(450, (_, t) => {
      const s = t * 0.45;
      victim.position.set(v0.x + vel.x * s, v0.y + vel.y * s - 4.9 * s * s, v0.z + vel.z * s);
      victim.rotation.set(spin.x * s, spin.y * s, spin.z * s);
      spawn({ pos: victim.position.clone(), vel: [0, 0, 0], color: accent, size: 0.12, life: 0.5 });
    }, ease.linear).then(() => {
      sfx.shatter();
      explode(victim, { impulse: vel.clone().multiplyScalar(0.3), power: 3.5, count: 60 });
    });
    await wait(300);
    await Promise.all([
      pop(sc.group, false, 250),
      tween(250, t => { attacker.position.y = 0.15 * (1 - t); }, ease.inCubic),
    ]);
    dispose(r);
    await glide(attacker, to, 420, 0.15);
  } }],
};

// index forces one finishing move per piece type (the macOS self-test and debugging); out of range falls back to
// the first.
export const killOverride = { index: null };
export function pickKill(type) {
  const list = KILLS[type];
  return list[killOverride.index ?? Math.floor(random() * list.length)] ?? list[0];
}

export async function capture(kill, { attacker, victim, to, shake }) {
  const accent = ACCENT[attacker.userData.c];
  await kill.run({ attacker, victim, to, accent, shake });
  attacker.position.copy(to);
  attacker.rotation.set(0, 0, 0);
  attacker.quaternion.identity();
  attacker.scale.setScalar(1);
}

// Checkmate finale: the beaten king topples and detonates.
export async function regicide(king, shake) {
  const { c } = king.userData, accent = ACCENT[c === 'w' ? 'b' : 'w'];
  const glow = glowUp(king, accent);
  sfx.rumble(1);
  await tween(900, t => {
    king.rotation.z = t * 1.45;
    glow(t);
    king.position.y = Math.sin(t * Math.PI) * 0.2;
  }, ease.inCubic);
  sfx.gong(); sfx.boom();
  shake(0.7);
  flash(king.position, accent, 120, 1200);
  ring(king.position, accent, { to: 8, dur: 1400 });
  ring(king.position, WHITE, { to: 4, dur: 900 });
  pillar(king.position, accent, { dur: 1600, radius: 0.8 });
  explode(king, { impulse: new THREE.Vector3(0, 3, 0), power: 7, count: 120 });
  burst(king.position.clone().setY(0.6), accent, 300, { speed: 7, size: 0.12, life: 1.6 });
  burst(king.position.clone().setY(0.6), WHITE, 100, { speed: 8, size: 0.06 });
}
