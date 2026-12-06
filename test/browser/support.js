// Test doubles for the browser modules: the APIs Node lacks (WebGL, Web Audio, Web Workers, canvas 2D) are
// replaced by small recording fakes; the DOM is happy-dom; three.js runs for real.
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import * as THREE from 'three';
import { updateFx } from '../../src/fx.js';

// Park-Miller, so every "random" animation replays identically.
export function seededRandom(seed = 42) {
  let state = seed;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

// Lets pending promise callbacks run: setImmediate fires after the microtask queue drains.
export const flush = () => new Promise(resolve => { setImmediate(resolve); });

// Steps the effect system in 50 ms frames until promise settles; fails if it takes more than maxMs.
export async function settle(promise, maxMs = 20_000) {
  let done = false;
  promise.then(() => { done = true; }, () => { done = true; });
  for (let elapsed = 0; elapsed <= maxMs; elapsed += 50) {
    await flush();
    if (done) return promise;
    updateFx(0.05);
  }
  throw new Error(`still running after ${maxMs} ms of frames`);
}

// A 2D context that accepts every drawing call and remembers them.
export function recordingContext() {
  const calls = [];
  return new Proxy({ calls }, {
    get: (target, key) => (key in target ? target[key] : (...args) => { calls.push([key, ...args]); }),
    set: (target, key, value) => { target[key] = value; return true; },
  });
}

export function fakeDocument() {
  return { createElement: () => ({ getContext: () => recordingContext() }) };
}

// Enough of WebGLRenderer for the scene, PMREM, the composer and the app loop. render() updates world matrices
// as the real renderer does, so raycasting sees the same scene graph the screen would.
export class FakeRenderer {
  constructor() {
    this.shadowMap = { enabled: false, autoUpdate: true, needsUpdate: false };
    this.pixelRatio = 1;
    this.size = new THREE.Vector2(1, 1);
    this.compiled = [];
    this.renders = 0;
    this.xr = { enabled: false };
    this.autoClear = true;
    this.state = { buffers: { stencil: { setTest() {} }, color: { setMask() {} }, depth: { setMask() {} } } };
    this.clearColor = new THREE.Color();
    this.coordinateSystem = THREE.WebGLCoordinateSystem;
    this.toneMapping = THREE.NoToneMapping;
    this.outputColorSpace = THREE.SRGBColorSpace;
  }
  setPixelRatio(r) { this.pixelRatio = r; }
  getPixelRatio() { return this.pixelRatio; }
  setSize(w, h) { this.size.set(w, h); }
  getSize(target) { return target.copy(this.size); }
  getDrawingBufferSize(target) { return target.copy(this.size).multiplyScalar(this.pixelRatio); }
  compile(scene, camera) { this.compiled.push(scene.children.length); this.scene = scene; this.camera = camera; }
  render(scene, camera) {
    this.renders++;
    if (scene.matrixWorldAutoUpdate) scene.updateMatrixWorld();
    if (camera.parent === null) camera.updateMatrixWorld();
  }
  setAnimationLoop(loop) { this.loop = loop; }
  getRenderTarget() { return null; }
  setRenderTarget() {}
  getActiveCubeFace() { return 0; }
  getActiveMipmapLevel() { return 0; }
  getClearColor(target) { return target.copy(this.clearColor); }
  setClearColor(color) { this.clearColor.set(color); }
  getClearAlpha() { return 1; }
  setClearAlpha() {}
  clear() {}
  clearDepth() {}
  getContext() { return {}; }
}

export class FakeAudioParam {
  constructor() { this.value = 0; this.events = []; }
  setValueAtTime(v, t) { this.events.push(['set', v, t]); }
  exponentialRampToValueAtTime(v, t) { this.events.push(['ramp', v, t]); }
}

// Web Audio with a tiny sample rate: nodes record their connections and start times.
export class FakeAudioContext {
  static instances = [];
  constructor() {
    this.state = 'running';
    this.sampleRate = 100;
    this.currentTime = 10;
    this.destination = { kind: 'destination', inputs: [] };
    this.started = [];
    this.resumes = 0;
    FakeAudioContext.instances.push(this);
  }
  node(kind, extra = {}) {
    const node = { kind, inputs: [], ...extra, connect: target => { target.inputs.push(node); return target; } };
    return node;
  }
  source(kind, extra) {
    return this.node(kind, { ...extra, start: (...args) => this.started.push([kind, ...args]), stop() {} });
  }
  createGain() { return this.node('gain', { gain: new FakeAudioParam() }); }
  createDynamicsCompressor() {
    return this.node('compressor', { threshold: new FakeAudioParam(), ratio: new FakeAudioParam() });
  }
  createConvolver() { return this.node('convolver'); }
  createBiquadFilter() { return this.node('filter', { Q: new FakeAudioParam(), frequency: new FakeAudioParam() }); }
  createOscillator() {
    return this.source('oscillator', { detune: new FakeAudioParam(), frequency: new FakeAudioParam() });
  }
  createBufferSource() { return this.source('noise'); }
  createBuffer(channels, length) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return { length, getChannelData: c => data[c] };
  }
  resume() { this.resumes++; this.state = 'running'; return Promise.resolve(); }
}

// Workers answer through respond(request), set per test; the request log is the wire protocol.
export class FakeWorker {
  static instances = [];
  constructor(url, options) {
    this.url = url;
    this.options = options;
    this.requests = [];
    this.respond = null;
    FakeWorker.instances.push(this);
  }
  postMessage(request) {
    this.requests.push(request);
    if (this.respond) queueMicrotask(() => this.reply(request.id, this.respond(request)));
  }
  reply(id, result) { this.onmessage({ data: { id, result } }); }
  fail(message) { this.onerror({ message, preventDefault() {} }); }
}

const indexBody = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
  .match(/<body>([\s\S]*)<\/body>/)[1]
  .replace(/<script[\s\S]*?<\/script>/g, '');

// A happy-dom window loaded with index.html's markup, a canvas 2D fake and Web Audio.
export function browserWindow(url = 'http://localhost:5173/') {
  const window = new Window({ url, width: 1000, height: 800 });
  window.document.body.innerHTML = indexBody;
  window.HTMLCanvasElement.prototype.getContext = () => recordingContext();
  window.AudioContext = FakeAudioContext;
  return window;
}

// fetch routed by path; unknown paths fail like an absent server.
export function fakeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const path = new URL(url, 'http://localhost').pathname;
    calls.push({ path, init });
    const route = routes[path];
    if (!route) throw new TypeError(`fetch failed: ${path}`);
    const { status = 200, body } = await route(init);
    return { ok: status < 400, status, statusText: `status ${status}`, json: async () => body };
  };
  return { fetch, calls };
}

const OFF = { available: false, reason: 'Apple Intelligence is turned off.' };

// Boots the real app in a fresh window. Timers and Date are virtual (t.mock.timers); advance() moves them,
// the animation loop and promise callbacks forward together in 50 ms frames.
export async function bootApp(t, { url, prefs = {}, routes = {}, before } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const consoleInfo = t.mock.method(console, 'info', () => {});
  const { startApp } = await import('../../src/main.js');
  const window = browserWindow(url);
  for (const [key, value] of Object.entries(prefs)) window.localStorage.setItem(key, value);
  const net = fakeFetch({ '/coach/health': () => ({ body: OFF }), '/agent/agents': () => ({ body: { agents: [] } }),
    ...routes });
  globalThis.fetch = net.fetch;
  globalThis.Worker = FakeWorker;
  before?.(window);
  const renderer = new FakeRenderer();
  const workerCount = FakeWorker.instances.length;
  const hook = startApp(window, () => renderer);
  const [engine, coach] = FakeWorker.instances.slice(workerCount);
  let ts = performance.now();
  const app = {
    window, document: window.document, renderer, hook, engine, coach, net, consoleInfo,
    $: id => window.document.getElementById(id),
    async advance(ms) {
      for (let elapsed = 0; elapsed < ms; elapsed += 50) {
        t.mock.timers.tick(50);
        renderer.loop(ts += 50);
        await flush();
      }
    },
    async until(condition, maxMs = 30_000) {
      for (let elapsed = 0; !condition(); elapsed += 50) {
        if (elapsed > maxMs) throw new Error(`condition not met within ${maxMs} ms`);
        await app.advance(50);
      }
    },
    screenPoint(square, height) {
      const v = squarePosition(square, height).project(renderer.camera);
      return { clientX: (v.x + 1) / 2 * window.innerWidth, clientY: (1 - v.y) / 2 * window.innerHeight };
    },
    pointer(type, point) {
      app.$('c').dispatchEvent(new window.PointerEvent(type, { ...point, bubbles: true }));
    },
    // Clicks a piece at mid-height or, on an empty square, the tile centre.
    click(square) {
      const point = app.screenPoint(square, hook.game.board[square] ? 0.3 : 0);
      app.pointer('pointerdown', point);
      app.pointer('pointerup', point);
    },
    key(key, target = window.document.body) {
      target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }));
    },
  };
  await app.advance(50);
  return app;
}

const squarePosition = (s, y) => new THREE.Vector3((s & 7) - 3.5, y, 3.5 - (s >> 3));

// Plays the opening drop-in until every piece has landed.
export async function settled(app) {
  await app.until(() => !app.hook.busy);
  await app.advance(3000);
}
