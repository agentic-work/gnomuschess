// Frame-driven tweens and pooled visual effects (particles, shards, rings, bolts, special materials).
// Everything advances in updateFx(dt), so the speed multiplier and fxActive() (shadow updates) stay correct.
import * as THREE from 'three';

// ---------- Tweens ----------
export const ease = {
  linear: t => t,
  outCubic: t => 1 - (1 - t) ** 3,
  inCubic: t => t ** 3,
  inOutCubic: t => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2),
  outBack: t => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2,
  inBack: t => 2.7 * t ** 3 - 1.7 * t ** 2,
  inQuart: t => t ** 4,
};
const tweens = [];
export const speed = { value: 1 };
export function tween(dur, update, e = ease.inOutCubic) {
  return new Promise(resolve => { tweens.push({ t: 0, dur: Math.max(dur, 1), update, e, resolve }); });
}
export const wait = ms => tween(ms, () => {});

// Every random draw in the effects and kills goes through the injected source, so tests can replay an animation.
let rng = Math.random;
export const random = () => rng();
const rand = (a = 1) => (random() - 0.5) * 2 * a;

// Particles and debris bounce on the board and its frame (9.6 wide); beyond it they fall past the table edge.
const BOARD_HALF_EXTENT = 4.8;
const onBoard = (x, z) => Math.abs(x) < BOARD_HALF_EXTENT && Math.abs(z) < BOARD_HALF_EXTENT;

// ---------- Particle systems: one draw call each ----------
export const pointScale = { value: 1 };
class Particles {
  constructor(max, additive) {
    this.max = max; this.cursor = 0; this.live = 0;
    const g = this.geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(max * 3); this.col = new Float32Array(max * 3);
    this.size = new Float32Array(max); this.alpha = new Float32Array(max);
    const attributes = { position: [this.pos, 3], color: [this.col, 3], size: [this.size, 1], alpha: [this.alpha, 1] };
    for (const [name, [array, width]] of Object.entries(attributes)) {
      g.setAttribute(name, new THREE.BufferAttribute(array, width).setUsage(THREE.DynamicDrawUsage));
    }
    this.vel = new Float32Array(max * 3); this.life = new Float32Array(max); this.maxLife = new Float32Array(max);
    this.grav = new Float32Array(max); this.drag = new Float32Array(max); this.size0 = new Float32Array(max);
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: { scale: pointScale },
      vertexShader: `attribute float size; attribute float alpha; attribute vec3 color; uniform float scale;
        varying vec3 vC; varying float vA;
        void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
          gl_PointSize = size * scale * 300.0 / -mv.z; vC = color; vA = alpha; }`,
      fragmentShader: additive
        ? `varying vec3 vC; varying float vA;
          void main() { float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.05, d);
            gl_FragColor = vec4(vC * (1.0 + 2.0 * smoothstep(0.25, 0.0, d)), a * vA); }`
        : `varying vec3 vC; varying float vA;
          void main() { float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard;
            gl_FragColor = vec4(vC, smoothstep(0.5, 0.2, d) * vA); }`,
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    }));
    this.points.frustumCulled = false;
  }
  spawn({ pos, vel = [0, 0, 0], color, size = 0.08, life = 0.8, gravity = 0, drag = 1 }) {
    const i = this.cursor; this.cursor = (this.cursor + 1) % this.max;
    this.pos[i * 3] = pos.x; this.pos[i * 3 + 1] = pos.y; this.pos[i * 3 + 2] = pos.z;
    this.vel[i * 3] = vel[0]; this.vel[i * 3 + 1] = vel[1]; this.vel[i * 3 + 2] = vel[2];
    this.col[i * 3] = color.r; this.col[i * 3 + 1] = color.g; this.col[i * 3 + 2] = color.b;
    this.size[i] = this.size0[i] = size; this.life[i] = this.maxLife[i] = life;
    this.grav[i] = gravity; this.drag[i] = drag; this.live = this.max;
  }
  clear() {
    this.life.fill(0);
    this.update(0);
  }
  update(dt) {
    if (!this.live) return;
    let alive = 0;
    const { pos, vel, life, maxLife, grav, drag, size, size0, alpha } = this;
    for (let i = 0; i < this.max; i++) {
      if (life[i] <= 0) { if (alpha[i] !== 0) { alpha[i] = 0; size[i] = 0; } continue; }
      alive++;
      life[i] -= dt;
      const k = Math.exp(-drag[i] * dt), j = i * 3;
      vel[j] *= k; vel[j + 1] = vel[j + 1] * k + grav[i] * dt; vel[j + 2] *= k;
      pos[j] += vel[j] * dt; pos[j + 1] += vel[j + 1] * dt; pos[j + 2] += vel[j + 2] * dt;
      if (pos[j + 1] < 0.02 && onBoard(pos[j], pos[j + 2])) {
        pos[j + 1] = 0.02; vel[j + 1] *= -0.3; vel[j] *= 0.6; vel[j + 2] *= 0.6;
      }
      const f = Math.max(life[i] / maxLife[i], 0);
      alpha[i] = Math.min(1, f * 1.5); size[i] = size0[i] * (0.4 + 0.6 * f);
    }
    this.live = alive;
    for (const k of ['position', 'color', 'size', 'alpha']) this.geo.attributes[k].needsUpdate = true;
  }
}
const sparks = new Particles(5000, true);
const ash = new Particles(3000, false);
export const spawn = o => sparks.spawn(o);
export const spawnAsh = o => ash.spawn(o);

const tmp = new THREE.Vector3();
const BURST = { speed: 3, up: 1, size: 0.09, life: 0.9, gravity: -4, spread: 0.1, system: sparks };
export function burst(pos, color, n = 60, options = {}) {
  const { speed: sp, up, size, life, gravity, spread, system } = { ...BURST, ...options };
  for (let i = 0; i < n; i++) {
    tmp.set(rand(), random() * up, rand()).normalize().multiplyScalar(sp * (0.3 + random() * 0.7));
    system.spawn({ pos: { x: pos.x + rand(spread), y: pos.y + rand(spread), z: pos.z + rand(spread) },
      vel: [tmp.x, tmp.y, tmp.z],
      color, size: size * (0.5 + random()), life: life * (0.5 + random() * 0.7), gravity, drag: 2.2 });
  }
}
export const dust = (pos, color, n = 40, opts = {}) =>
  burst(pos, color, n, { speed: 2, up: 0.5, size: 0.2, life: 1.2, gravity: 0.3, spread: 0.25, system: ash, ...opts });

// ---------- Debris shards: one instanced draw call ----------
const MAXD = 800;
const dMesh = new THREE.InstancedMesh(new THREE.TetrahedronGeometry(0.075, 0),
  new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.3 }), MAXD);
dMesh.castShadow = true;
dMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
dMesh.frustumCulled = false;
const debris = Array.from({ length: MAXD }, () => ({
  life: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), q: new THREE.Quaternion(), w: new THREE.Vector3(), s: 1,
}));
let dCursor = 0, dAlive = false;
export const fxActive = () => tweens.length > 0 || dAlive;
const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
function hideDebris() {
  debris.forEach((d, i) => { d.life = 0; dMesh.setMatrixAt(i, hidden); });
  dMesh.instanceMatrix.needsUpdate = true;
  dAlive = false;
}
for (let i = 0; i < MAXD; i++) dMesh.setColorAt(i, new THREE.Color());
hideDebris();
const SHATTER = { count: 45, impulse: new THREE.Vector3(), power: 3, chunk: 1 };
// height: the band above pos the shards start in. chunk scales shard size; impulse is added to every shard.
export function shatter(pos, { height, color, ...options }) {
  const { count, impulse, power, chunk } = { ...SHATTER, ...options };
  for (let i = 0; i < count; i++) {
    const d = debris[dCursor];
    dMesh.setColorAt(dCursor, color);
    dCursor = (dCursor + 1) % MAXD;
    d.life = 1.8 + random();
    d.p.set(pos.x + rand(0.22), pos.y + random() * height, pos.z + rand(0.22));
    d.v.set(rand(), random() * 0.8 + 0.3, rand()).normalize().multiplyScalar(power * (0.4 + random())).add(impulse);
    d.q.random(); d.w.set(rand(12), rand(12), rand(12)); d.s = (0.6 + random() * 1.2) * chunk;
  }
  dMesh.instanceColor.needsUpdate = true;
}
const dm = new THREE.Matrix4(), dq = new THREE.Quaternion(), de = new THREE.Euler(), ds = new THREE.Vector3();
function updateDebris(dt) {
  let any = false;
  for (let i = 0; i < MAXD; i++) {
    const d = debris[i];
    if (d.life <= 0) continue;
    any = true;
    d.life -= dt;
    d.v.y -= 9.8 * dt;
    d.p.addScaledVector(d.v, dt);
    const r = 0.04 * d.s;
    if (onBoard(d.p.x, d.p.z) && d.p.y < r) {
      d.p.y = r; d.v.y *= -0.3; d.v.x *= 0.65; d.v.z *= 0.65; d.w.multiplyScalar(0.6);
    }
    dq.setFromEuler(de.set(d.w.x * dt, d.w.y * dt, d.w.z * dt));
    d.q.multiply(dq);
    const sc = d.life <= 0 ? 0 : d.s * Math.min(1, d.life / 0.5);
    dm.compose(d.p, d.q, ds.setScalar(sc));
    dMesh.setMatrixAt(i, dm);
  }
  if (any) dMesh.instanceMatrix.needsUpdate = true;
  dAlive = any;
}

// ---------- Pooled additive meshes ----------
const addMat = () => new THREE.MeshBasicMaterial({
  transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
});
let root;

const ringGeo = new THREE.RingGeometry(0.85, 1, 64).rotateX(-Math.PI / 2);
const rings = [];
export function ring(pos, color, { to = 3, dur = 600, y = 0.03 } = {}) {
  let r = rings.find(candidate => !candidate.visible);
  if (!r) { r = new THREE.Mesh(ringGeo, addMat()); rings.push(r); root.add(r); }
  r.visible = true;
  r.position.set(pos.x, y, pos.z);
  r.material.color.copy(color).multiplyScalar(3);
  return tween(dur, t => { r.scale.setScalar(0.1 + to * t); r.material.opacity = 1 - t; }, ease.outCubic)
    .then(() => { r.visible = false; });
}

const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 24, 1, true).translate(0, 0.5, 0);
const pillars = [];
export function pillar(pos, color, { dur = 900, radius = 0.45, height = 14 } = {}) {
  let beam = pillars.find(b => !b.visible);
  if (!beam) { beam = new THREE.Mesh(beamGeo, addMat()); pillars.push(beam); root.add(beam); }
  beam.visible = true;
  beam.position.set(pos.x, 0, pos.z);
  beam.material.color.copy(color).multiplyScalar(2.5);
  return tween(dur, t => {
    const grow = Math.min(1, t * 4), fade = t > 0.6 ? 1 - (t - 0.6) / 0.4 : 1;
    const r = radius * (0.3 + 0.7 * grow) * fade + 0.02;
    beam.scale.set(r, height, r);
    beam.material.opacity = 0.55 * fade * grow;
  }, ease.linear).then(() => { beam.visible = false; });
}

// Jagged tube between two points (lightning, disintegration rays).
export function bolt(from, to, color, { dur = 220, radius = 0.03, jag = 0.28 } = {}) {
  const pts = [], n = 14, d = to.clone().sub(from);
  for (let i = 0; i <= n; i++) {
    const p = from.clone().addScaledVector(d, i / n);
    if (i > 0 && i < n) p.add(new THREE.Vector3(rand(jag), rand(jag), rand(jag)));
    pts.push(p);
  }
  const geo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 28, radius, 5);
  const mat = addMat();
  mat.color.copy(color).multiplyScalar(2.2);
  const mesh = new THREE.Mesh(geo, mat);
  root.add(mesh);
  return tween(dur, t => { mat.opacity = 1 - t * t; }, ease.linear)
    .then(() => { root.remove(mesh); geo.dispose(); mat.dispose(); });
}

// Glowing orb projectile used by the king's scepter.
const orbGeo = new THREE.SphereGeometry(1, 20, 14);
export function orb(color, radius = 0.12) {
  const white = new THREE.Color('#ffffff').multiplyScalar(3);
  const core = new THREE.Mesh(orbGeo, new THREE.MeshBasicMaterial({ color: white, toneMapped: false }));
  const halo = new THREE.Mesh(orbGeo, addMat());
  halo.material.color.copy(color).multiplyScalar(2);
  halo.material.opacity = 0.6;
  halo.scale.setScalar(2.2);
  core.add(halo);
  core.scale.setScalar(radius);
  root.add(core);
  core.userData.dispose = () => { root.remove(core); core.material.dispose(); halo.material.dispose(); };
  return core;
}

// Sword slash trail: a ribbon following the blade (base -> tip) over time.
export function trail(color, samples = 24) {
  const pos = new Float32Array(samples * 2 * 3), alpha = new Float32Array(samples * 2);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('alpha', new THREE.BufferAttribute(alpha, 1).setUsage(THREE.DynamicDrawUsage));
  const idx = [];
  for (let i = 0; i < samples - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  geo.setIndex(idx);
  const mat = new THREE.ShaderMaterial({
    uniforms: { color: { value: color.clone().multiplyScalar(2.5) }, fade: { value: 1 } },
    vertexShader: `attribute float alpha; varying float vA;
      void main(){ vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 color; uniform float fade; varying float vA;
      void main(){ gl_FragColor = vec4(color, vA * fade); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  root.add(mesh);
  const hist = [];
  return {
    push(base, tip) {
      hist.unshift([base.clone(), tip.clone()]);
      if (hist.length > samples) hist.pop();
      for (let i = 0; i < samples; i++) {
        const [b, t] = hist[Math.min(i, hist.length - 1)];
        pos.set([b.x, b.y, b.z], i * 6); pos.set([t.x, t.y, t.z], i * 6 + 3);
        const a = i < hist.length ? (1 - i / samples) : 0;
        alpha[i * 2] = a * 0.2; alpha[i * 2 + 1] = a;
      }
      geo.attributes.position.needsUpdate = true; geo.attributes.alpha.needsUpdate = true;
    },
    end(ms = 300) {
      return tween(ms, t => { mat.uniforms.fade.value = 1 - t; }, ease.linear)
        .then(() => { root.remove(mesh); geo.dispose(); mat.dispose(); });
    },
  };
}

// Rotating rune circle on the ground (bishop smite).
let runeTex, doc;
function runeTexture() {
  if (runeTex) return runeTex;
  const c = doc.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.translate(256, 256);
  g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineWidth = 6;
  for (const r of [240, 200, 120]) { g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke(); }
  g.lineWidth = 4;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    g.beginPath();
    g.moveTo(Math.cos(a) * 200, Math.sin(a) * 200);
    g.lineTo(Math.cos(a + Math.PI * 2 / 3) * 200, Math.sin(a + Math.PI * 2 / 3) * 200);
    g.stroke();
  }
  g.font = 'bold 30px serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const glyphs = 'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃᛇᛈᛉᛊᛏᛒ';
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2;
    g.save(); g.rotate(a); g.fillText(glyphs[i], 0, -220); g.restore();
  }
  runeTex = new THREE.CanvasTexture(c);
  return runeTex;
}
export function runeCircle(pos, color, dur = 1400, size = 1.6) {
  const mat = new THREE.MeshBasicMaterial({
    map: runeTexture(), color: color.clone().multiplyScalar(2.5), transparent: true, blending: THREE.AdditiveBlending,
    depthWrite: false, toneMapped: false,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2), mat);
  m.position.set(pos.x, 0.025, pos.z);
  root.add(m);
  return tween(dur, t => {
    m.rotation.y = t * 3;
    m.scale.setScalar(t < 0.15 ? t / 0.15 : 1);
    mat.opacity = t > 0.75 ? (1 - t) / 0.25 : 1;
  }, ease.linear).then(() => { root.remove(m); m.geometry.dispose(); mat.dispose(); });
}

// ---------- Special victim materials ----------
// Dissolve: erodes the piece top-down with noise; burning edge glows.
const NOISE = `
  float h3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float vnoise(vec3 x){ vec3 i = floor(x); vec3 f = fract(x); f = f*f*(3.0-2.0*f);
    return mix(mix(mix(h3(i), h3(i+vec3(1,0,0)), f.x), mix(h3(i+vec3(0,1,0)), h3(i+vec3(1,1,0)), f.x), f.y),
               mix(mix(h3(i+vec3(0,0,1)), h3(i+vec3(1,0,1)), f.x),
                   mix(h3(i+vec3(0,1,1)), h3(i+vec3(1,1,1)), f.x), f.y), f.z); }`;
export function dissolveMaterial(base, edgeColor) {
  const mat = base.clone();
  const u = {
    uProgress: { value: 0 }, uEdge: { value: edgeColor.clone().multiplyScalar(4) }, uBaseY: { value: 0 },
    uHeight: { value: 1 }, uChar: { value: 0 },
  };
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWPos; uniform float uProgress; uniform vec3 uEdge;
        uniform float uBaseY; uniform float uHeight; uniform float uChar;
        ${NOISE}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        float hgt = clamp((vWPos.y - uBaseY) / uHeight, 0.0, 1.0);
        float key = vnoise(vWPos * 9.0) * 0.45 + (1.0 - hgt) * 0.55;
        if (key < uProgress * 1.05) discard;
        float edge = 1.0 - smoothstep(0.0, 0.07, key - uProgress * 1.05);`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05), uChar);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += uEdge * edge * step(0.001, uProgress);`);
  };
  mat.customProgramCacheKey = () => 'dissolve';
  mat.userData.u = u;
  return mat;
}

// Clipped halves for clean cuts. Each half renders the body plus a glowing inner cut face.
export function cutMaterials(base, glow) {
  const plane = new THREE.Plane();
  const outer = base.clone();
  outer.clippingPlanes = [plane];
  outer.clipShadows = true;
  const inner = new THREE.MeshBasicMaterial({
    color: glow.clone().multiplyScalar(3), side: THREE.BackSide, clippingPlanes: [plane], toneMapped: false,
  });
  return { plane, outer, inner };
}

// ---------- Flash light ----------
let flashLight;
export function flash(pos, color, intensity = 60, dur = 500) {
  flashLight.position.set(pos.x, pos.y + 1, pos.z);
  flashLight.color.copy(color);
  return tween(dur, t => { flashLight.intensity = intensity * 0.35 * (1 - t) ** 2; }, ease.linear);
}

// Attaches the effect pools to a scene. Calling it again moves them to a new scene and drops all running
// effects and tweens, whose objects belong to the old one.
export function initFx({ scene, light, document, rng: source }) {
  root = scene; flashLight = light; doc = document; rng = source;
  tweens.length = 0;
  rings.length = 0;
  pillars.length = 0;
  runeTex = undefined;
  sparks.clear();
  ash.clear();
  hideDebris();
  scene.add(sparks.points, ash.points, dMesh);
}

export function updateFx(frameSeconds) {
  const dt = frameSeconds * speed.value;
  for (let i = tweens.length - 1; i >= 0; i--) {
    const tw = tweens[i];
    tw.t += dt * 1000;
    const k = Math.min(tw.t / tw.dur, 1);
    tw.update(tw.e(k), k);
    if (k >= 1) { tweens.splice(i, 1); tw.resolve(); }
  }
  sparks.update(dt);
  ash.update(dt);
  updateDebris(dt);
}
