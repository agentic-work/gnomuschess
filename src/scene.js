// The 3D world: renderer, camera, board tiles (one InstancedMesh, instanceId = square), lights, themed
// environments and bloom. main.js relies on the object createScene returns and on squarePos (a1 = 0).
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { applyPieceTheme } from './pieces.js';
import { BOARD_COLORS } from './themes.js';

export const squarePos = (s, y = 0) => new THREE.Vector3((s & 7) - 3.5, y, 3.5 - (s >> 3));

// ---------- Procedural textures ----------
function canvasTex(doc, size, draw) {
  const c = doc.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}
// Park-Miller generator: procedural textures and tile shading come out the same on every load.
const seeded = seed => {
  let state = seed;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
};
const TEX = {
  marble: doc => canvasTex(doc, 256, (g, n) => {
    const rnd = seeded(7);
    g.fillStyle = '#fff'; g.fillRect(0, 0, n, n);
    for (let i = 0; i < 14; i++) {
      g.strokeStyle = `rgba(0,0,0,${0.03 + rnd() * 0.07})`; g.lineWidth = 0.5 + rnd() * 2.5;
      g.beginPath(); let x = rnd() * n, y = 0; g.moveTo(x, y);
      while (y < n) { x += (rnd() - 0.5) * 40; y += 10 + rnd() * 20; g.lineTo(x, y); }
      g.stroke();
    }
  }),
  wood: doc => canvasTex(doc, 256, (g, n) => {
    const rnd = seeded(11);
    g.fillStyle = '#fff'; g.fillRect(0, 0, n, n);
    for (let y = 0; y < n; y += 2) {
      const v = 0.86 + Math.sin(y * 0.09 + Math.sin(y * 0.013) * 6) * 0.07 + rnd() * 0.04;
      g.fillStyle = `rgba(0,0,0,${1 - v})`;
      g.fillRect(0, y, n, 2);
    }
    for (let i = 0; i < 3; i++) {
      g.strokeStyle = 'rgba(60,30,10,0.05)'; g.lineWidth = 2;
      const cy = rnd() * n, cx = rnd() * n;
      g.beginPath(); g.ellipse(cx, cy, 18 + rnd() * 10, 5 + rnd() * 3, 0, 0, Math.PI * 2); g.stroke();
    }
  }),
  stone: doc => canvasTex(doc, 256, (g, n) => {
    const rnd = seeded(23);
    g.fillStyle = '#fff'; g.fillRect(0, 0, n, n);
    for (let i = 0; i < 2500; i++) {
      g.fillStyle = `rgba(0,0,0,${rnd() * 0.12})`;
      const s = 1 + rnd() * 3; g.fillRect(rnd() * n, rnd() * n, s, s);
    }
    g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = 1.2;
    for (let i = 0; i < 5; i++) {
      g.beginPath(); let x = rnd() * n, y = rnd() * n; g.moveTo(x, y);
      for (let k = 0; k < 6; k++) { x += (rnd() - 0.5) * 50; y += (rnd() - 0.5) * 50; g.lineTo(x, y); }
      g.stroke();
    }
  }),
};

function labelTexture(doc, color) {
  return canvasTex(doc, 1024, (g) => {
    const unit = 1024 / 9.6, off = 0.8 * unit;
    g.fillStyle = color;
    g.font = `600 ${unit * 0.32}px Georgia, serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let i = 0; i < 8; i++) {
      const p = off + (i + 0.5) * unit;
      g.fillText('abcdefgh'[i], p, 1024 - off / 2); g.fillText('abcdefgh'[i], p, off / 2);
      g.fillText(String(8 - i), off / 2, p); g.fillText(String(8 - i), 1024 - off / 2, p);
    }
  });
}

// ---------- Environments ----------
const BOOK_COUNT = 520;
function buildLibrary(wood) {
  const g = new THREE.Group();
  const tableTex = wood.clone(); tableTex.repeat.set(3, 2); tableTex.needsUpdate = true;
  const table = new THREE.Mesh(new THREE.BoxGeometry(30, 0.6, 20).translate(0, -0.82, 0),
    new THREE.MeshStandardMaterial({ map: tableTex, color: '#6b3f22', roughness: 0.55 }));
  table.receiveShadow = true;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(120, 120).rotateX(-Math.PI / 2).translate(0, -6, 0),
    new THREE.MeshStandardMaterial({ color: '#1a100a', roughness: 0.9 }));
  g.add(table, floor);
  // Bookshelves: one instanced mesh for every book.
  const shelfMat = new THREE.MeshStandardMaterial({ color: '#2a170c', roughness: 0.8 });
  const books = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.7 }), BOOK_COUNT);
  const rnd = seeded(5);
  let k = 0;
  for (const [x, z, ry] of [[-10, -13, 0], [0, -14, 0], [10, -13, 0], [-15, -4, Math.PI / 2], [15, -4, -Math.PI / 2]]) {
    const shelf = new THREE.Mesh(new THREE.BoxGeometry(8, 9, 1.2), shelfMat);
    shelf.position.set(x, 1.5, z); shelf.rotation.y = ry;
    g.add(shelf);
    k = shelveBooks(books, shelf, k, rnd);
  }
  books.count = k;
  g.add(books);
  return g;
}

// Fills one shelf's five rows left to right with books of random width and height; returns the next free index.
function shelveBooks(books, shelf, first, rnd) {
  const palette = ['#5b1a1a', '#1d3b2a', '#23304f', '#6b4a1f', '#3e1f3b', '#7a6a4f'];
  const m = new THREE.Matrix4(), col = new THREE.Color(), up = new THREE.Vector3(0, 1, 0), ry = shelf.rotation.y;
  let k = first;
  for (let row = 0; row < 5; row++) {
    for (let bx = -3.7; bx < 3.6 && k < BOOK_COUNT;) {
      const w = 0.15 + rnd() * 0.18, h = 1.0 + rnd() * 0.5;
      const local = new THREE.Vector3(bx + w / 2, -2.6 + row * 1.7 + h / 2, 0.65);
      local.applyAxisAngle(up, ry).add(shelf.position);
      m.compose(local, new THREE.Quaternion().setFromAxisAngle(up, ry), new THREE.Vector3(w, h, 0.9));
      books.setMatrixAt(k, m);
      books.setColorAt(k++, col.set(palette[Math.floor(rnd() * palette.length)]).offsetHSL(0, 0, (rnd() - 0.5) * 0.08));
      bx += w + 0.01;
    }
  }
  return k;
}

function buildVoid() {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.CylinderGeometry(5.2, 6.5, 2.2, 8, 1).translate(0, -1.6, 0).rotateY(Math.PI / 8),
    new THREE.MeshStandardMaterial({ color: '#0f0b14', roughness: 0.6, metalness: 0.5 })));
  return g;
}

const LAVA_SHADER = {
  vertexShader: `varying vec2 vP;
    void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `uniform float time; varying vec2 vP;
    float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
      return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
    float fbm(vec2 p){
      float v = 0.0, a = 0.5;
      for (int i = 0; i < 5; i++) { v += a * n(p); p *= 2.03; a *= 0.5; }
      return v;
    }
    void main(){
      vec2 p = vP * 0.25;
      float w = fbm(p + vec2(time * 0.04, -time * 0.03));
      float v = fbm(p * 1.7 + w * 2.0 + vec2(-time * 0.05, time * 0.02));
      vec3 c = mix(vec3(0.03, 0.005, 0.0), vec3(0.75, 0.08, 0.0), smoothstep(0.42, 0.62, v));
      c = mix(c, vec3(1.0, 0.55, 0.1), smoothstep(0.62, 0.8, v));
      c *= smoothstep(45.0, 12.0, length(vP));
      gl_FragColor = vec4(c * 1.8, 1.0);
    }`,
};
const ROCK_COUNT = 14;

// A rough pedestal over a lava sea, with rocks floating around the board. userData.update(t) animates it.
function buildVolcano() {
  const g = new THREE.Group();
  const rnd = seeded(3);
  const pedGeo = new THREE.CylinderGeometry(5.4, 3.2, 3.2, 12, 5).translate(0, -2.1, 0);
  const p = pedGeo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    if (p.getY(i) > -0.6) continue;
    p.setXYZ(i, p.getX(i) * (0.9 + rnd() * 0.25), p.getY(i) + (rnd() - 0.5) * 0.4, p.getZ(i) * (0.9 + rnd() * 0.25));
  }
  pedGeo.computeVertexNormals();
  const pedestal = new THREE.MeshStandardMaterial({ color: '#1a1412', roughness: 0.95, flatShading: true });
  g.add(new THREE.Mesh(pedGeo, pedestal));
  const lavaMat = new THREE.ShaderMaterial({ uniforms: { time: { value: 0 } }, ...LAVA_SHADER });
  g.add(new THREE.Mesh(new THREE.PlaneGeometry(100, 100, 1, 1).rotateX(-Math.PI / 2).translate(0, -3.2, 0), lavaMat));
  const rock = new THREE.MeshStandardMaterial({ color: '#221a17', roughness: 1, flatShading: true });
  const rocks = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0), rock, ROCK_COUNT);
  const rockData = Array.from({ length: ROCK_COUNT }, (_, i) => {
    const a = (i / ROCK_COUNT) * Math.PI * 2 + rnd(), r = 8 + rnd() * 7;
    return { x: Math.cos(a) * r, z: Math.sin(a) * r, y: -1 + rnd() * 3, s: 0.3 + rnd() * 0.8, ph: rnd() * 6 };
  });
  g.add(rocks);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  const v = new THREE.Vector3(), s = new THREE.Vector3();
  g.userData.update = t => {
    lavaMat.uniforms.time.value = t;
    rockData.forEach((r, i) => {
      const spot = v.set(r.x, r.y + Math.sin(t * 0.6 + r.ph) * 0.3, r.z);
      m.compose(spot, q.setFromEuler(e.set(t * 0.1 + r.ph, t * 0.07, 0)), s.setScalar(r.s));
      rocks.setMatrixAt(i, m);
    });
    rocks.instanceMatrix.needsUpdate = true;
  };
  return g;
}

// The one piece Node cannot build: tests hand createScene a recording renderer instead.
/* node:coverage ignore next 3 */
export function createWebGLRenderer(canvas) {
  return new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
}

const MAX_PIXEL_RATIO = 2;
const FPS_FLOOR = 45; // below this over a sample, the render resolution steps down by PIXEL_RATIO_STEP
const PIXEL_RATIO_STEP = 0.5;
const FPS_SAMPLE_SECONDS = 2;
const PORTRAIT_FIT = 1.25; // narrower than this, the vertical FOV widens so the whole board stays in view
const FOV = 42;
const TILE_SHADE_SEED = 13;
const SHAKE_DECAY_PER_SECOND = 7;

function configureRenderer(renderer, pixelRatio) {
  renderer.setPixelRatio(pixelRatio);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.localClippingEnabled = true;
}

function createCamera(canvas) {
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 200);
  camera.position.set(0, 10.5, 10.5);
  const controls = new OrbitControls(camera, canvas);
  controls.target.set(0, 0, 0.2);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 7;
  controls.maxDistance = 22;
  controls.maxPolarAngle = 1.32;
  controls.enablePan = false;
  return { camera, controls };
}

// Light count is fixed for the whole session so shaders never recompile mid-game.
function createLights(scene) {
  const hemi = new THREE.HemisphereLight();
  const key = new THREE.DirectionalLight();
  key.position.set(4, 12, 6);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = key.shadow.camera.bottom = -6;
  key.shadow.camera.right = key.shadow.camera.top = 6;
  key.shadow.camera.near = 2;
  key.shadow.camera.far = 30;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.02;
  const rims = [new THREE.PointLight('#fff', 1, 18, 1.6), new THREE.PointLight('#fff', 1, 18, 1.6)];
  const fxLight = new THREE.PointLight('#ffffff', 0, 9, 2);
  scene.add(hemi, key, ...rims, fxLight);
  return {
    fxLight,
    apply(t) {
      hemi.color.set(t.hemi[0]); hemi.groundColor.set(t.hemi[1]); hemi.intensity = t.hemi[2];
      key.color.set(t.key[0]); key.intensity = t.key[1];
      t.rims.forEach(([c, i, p], k) => { rims[k].color.set(c); rims[k].intensity = i; rims[k].position.set(...p); });
    },
  };
}

// Tiles (one instanced draw call), frame and coordinate labels. paint() sets the light/dark square colours.
function createBoard(scene, doc) {
  const textures = { marble: TEX.marble(doc), wood: TEX.wood(doc), stone: TEX.stone(doc) };
  const tileMat = new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.08 });
  const tiles = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.14, 1).translate(0, -0.07, 0), tileMat, 64);
  tiles.receiveShadow = true;
  const baseColors = Array.from({ length: 64 }, () => new THREE.Color());
  const shade = seeded(TILE_SHADE_SEED);
  const jitter = Array.from({ length: 64 }, () => (shade() - 0.5) * 0.03);
  for (let s = 0; s < 64; s++) {
    tiles.setMatrixAt(s, new THREE.Matrix4().makeTranslation(squarePos(s)));
    tiles.setColorAt(s, baseColors[s]);
  }
  const frameMat = new THREE.MeshStandardMaterial();
  const frame = new THREE.Mesh(new THREE.BoxGeometry(9.6, 0.5, 9.6).translate(0, -0.27, 0), frameMat);
  frame.receiveShadow = true;
  const labelMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false });
  const labels = new THREE.Mesh(new THREE.PlaneGeometry(9.6, 9.6).rotateX(-Math.PI / 2), labelMat);
  labels.position.y = -0.015;
  scene.add(tiles, frame, labels);

  const paint = ([light, dark]) => {
    for (let s = 0; s < 64; s++) {
      const isLight = ((s & 7) + (s >> 3)) % 2 === 1;
      baseColors[s].set(isLight ? light : dark).offsetHSL(0, 0, jitter[s]);
    }
  };
  function apply(t) {
    tileMat.map = textures[t.tiles.tex]; tileMat.needsUpdate = true;
    frameMat.color.set(t.frame.color); frameMat.roughness = t.frame.roughness; frameMat.metalness = t.frame.metalness;
    frameMat.map = t.frame.tex ? textures[t.frame.tex] : null; frameMat.needsUpdate = true;
    labelMat.map?.dispose(); labelMat.map = labelTexture(doc, t.labels); labelMat.needsUpdate = true;
  }
  return { tiles, baseColors, textures, paint, apply };
}

// The glowing strips around the squares; their colour runs from inlay[0] at the rank 8 edge to inlay[1] at rank 1.
function createInlays(scene) {
  const inlayMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  const strips = [[8.2, 0.05, 0, 4.08], [8.2, 0.05, 0, -4.08], [0.05, 8.2, 4.08, 0], [0.05, 8.2, -4.08, 0]];
  const geos = strips.map(([w, d, x, z]) => {
    const geo = new THREE.BoxGeometry(w, 0.04, d).translate(x, -0.02, z);
    geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3));
    scene.add(new THREE.Mesh(geo, inlayMat));
    return geo;
  });
  return t => {
    const a = new THREE.Color(t.inlay[0]), b = new THREE.Color(t.inlay[1]), c = new THREE.Color();
    for (const geo of geos) {
      const p = geo.attributes.position, col = geo.attributes.color;
      for (let i = 0; i < p.count; i++) {
        c.copy(a).lerp(b, (p.getZ(i) + 4.1) / 8.2).multiplyScalar(t.inlayGlow);
        col.setXYZ(i, c.r, c.g, c.b);
      }
      col.needsUpdate = true;
    }
  };
}

const EMBER_COUNT = 500;
const EMBER_SHADER = {
  vertexShader: `attribute float seed; uniform float time; uniform float scale; uniform float speed;
    uniform float sizeMul;
    varying float vA; varying float vS;
    void main() {
      vec3 p = position;
      p.y = mod(p.y + time * speed * (0.8 + seed * 1.3) + 2.0, 12.0) - 2.0;
      p.x += sin(time * 0.6 + seed * 40.0) * 0.4;
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = (2.0 + seed * 4.0) * sizeMul * scale * 10.0 / -mv.z;
      vA = smoothstep(-2.0, 1.0, p.y) * (1.0 - smoothstep(7.0, 10.0, p.y)); vS = seed;
    }`,
  fragmentShader: `uniform vec3 colA; uniform vec3 colB; uniform float opacity; varying float vA; varying float vS;
    void main() {
      float d = length(gl_PointCoord - 0.5);
      gl_FragColor = vec4(mix(colA, colB, step(0.5, vS)) * 2.0, smoothstep(0.5, 0.0, d) * vA * opacity);
    }`,
};

// Ambient motes / embers: one points draw call, animated in the vertex shader. Returns the shader uniforms.
function createEmbers(scene, rng) {
  const pos = new Float32Array(EMBER_COUNT * 3), seed = new Float32Array(EMBER_COUNT);
  for (let i = 0; i < EMBER_COUNT; i++) {
    pos.set([(rng() - 0.5) * 30, rng() * 12 - 2, (rng() - 0.5) * 30], i * 3);
    seed[i] = rng();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
  const material = new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 }, scale: { value: 1 }, speed: { value: 0.3 }, sizeMul: { value: 1 }, opacity: { value: 0.8 },
      colA: { value: new THREE.Color() }, colB: { value: new THREE.Color() } },
    ...EMBER_SHADER,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const embers = new THREE.Points(geo, material);
  embers.frustumCulled = false;
  scene.add(embers);
  return material.uniforms;
}

// Camera shake: a random offset each frame, decaying exponentially. restore() takes this frame's offset back
// after rendering, so the orbit controls never see it.
// Fed each frame's seconds, answers the frame rate at the end of each FPS_SAMPLE_SECONDS window and undefined on
// the frames between.
function frameRateSampler() {
  let frames = 0, elapsed = 0;
  return dt => {
    frames++;
    elapsed += dt;
    if (elapsed <= FPS_SAMPLE_SECONDS) return undefined;
    const fps = frames / elapsed;
    frames = 0;
    elapsed = 0;
    return fps;
  };
}

function createShake(camera, rng) {
  let amount = 0;
  const offset = new THREE.Vector3();
  return {
    add: a => { amount = Math.max(amount, a); },
    displace(dt) {
      if (amount > 0.001) {
        offset.set(rng() - 0.5, rng() - 0.5, rng() - 0.5).multiplyScalar(amount);
        camera.position.add(offset);
        amount *= Math.exp(-dt * SHAKE_DECAY_PER_SECOND);
      } else offset.set(0, 0, 0);
    },
    restore: () => camera.position.sub(offset),
  };
}

function createComposer(renderer, scene, camera) {
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.6, 0.4, 1.0);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  return { composer, bloom };
}

// Vertical FOV (degrees) for an aspect ratio: on narrow screens it widens so the horizontal view stays as wide.
export const fitFov = aspect =>
  (aspect >= PORTRAIT_FIT
    ? FOV
    : 2 * Math.atan(Math.tan((FOV / 2) * Math.PI / 180) * PORTRAIT_FIT / aspect) * 180 / Math.PI);

// renderer: a WebGLRenderer (createWebGLRenderer). view: the window (size, pixel ratio, resize events).
// rng: randomness for ember placement and camera shake.
export function createScene(canvas, { renderer, view, rng }) {
  let pixelRatio = Math.min(view.devicePixelRatio, MAX_PIXEL_RATIO);
  configureRenderer(renderer, pixelRatio);

  const scene = Object.assign(new THREE.Scene(), { background: new THREE.Color() });
  scene.fog = new THREE.FogExp2('#000', 0.03);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const { camera, controls } = createCamera(canvas);
  const lights = createLights(scene);
  const board = createBoard(scene, canvas.ownerDocument);
  const paintInlays = createInlays(scene);
  const worlds = { library: buildLibrary(board.textures.wood), void: buildVoid(), volcano: buildVolcano() };
  Object.values(worlds).forEach(w => { w.visible = false; scene.add(w); });
  const embers = createEmbers(scene, rng);
  const { composer, bloom } = createComposer(renderer, scene, camera);

  let theme = null, boardScheme = 'theme', world = null;
  const paintBoard = () => board.paint(BOARD_COLORS[boardScheme] ?? [theme.tiles.light, theme.tiles.dark]);
  function applyTheme(t) {
    theme = t;
    scene.background.set(t.background);
    scene.fog.color.set(t.background);
    scene.fog.density = t.fog;
    scene.environmentIntensity = t.env;
    renderer.toneMappingExposure = t.exposure;
    [bloom.strength, bloom.radius, bloom.threshold] = t.bloom;
    lights.apply(t);
    board.apply(t);
    paintInlays(t);
    embers.colA.value.set(t.motes.a); embers.colB.value.set(t.motes.b);
    embers.speed.value = t.motes.speed; embers.sizeMul.value = t.motes.size; embers.opacity.value = t.motes.opacity;
    Object.values(worlds).forEach(w => { w.visible = false; });
    world = worlds[t.world]; world.visible = true;
    applyPieceTheme(t);
    paintBoard();
    renderer.shadowMap.needsUpdate = true;
  }
  const setBoardScheme = s => { boardScheme = s; if (theme) paintBoard(); };

  function resize() {
    const w = view.innerWidth, h = view.innerHeight;
    renderer.setSize(w, h, false);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(w, h);
    bloom.resolution.set(w / 2, h / 2);
    camera.aspect = w / h;
    camera.fov = fitFov(camera.aspect);
    camera.updateProjectionMatrix();
    embers.scale.value = pixelRatio * h / 900;
  }
  view.addEventListener('resize', resize);
  resize();

  const shake = createShake(camera, rng);
  const sampleFps = frameRateSampler();
  // Returns the measured frame rate at the end of each sample window, undefined on other frames.
  function render(dt, time) {
    controls.update();
    embers.time.value = time;
    world?.userData.update?.(time);
    shake.displace(dt);
    composer.render();
    shake.restore();
    const fps = sampleFps(dt);
    if (fps !== undefined && fps < FPS_FLOOR && pixelRatio > 1) {
      pixelRatio = Math.max(1, pixelRatio - PIXEL_RATIO_STEP);
      renderer.setPixelRatio(pixelRatio);
      resize();
    }
    return fps;
  }

  return { renderer, scene, camera, controls, tiles: board.tiles, baseColors: board.baseColors, fxLight: lights.fxLight,
    render, shake: shake.add, applyTheme, setBoardScheme };
}
