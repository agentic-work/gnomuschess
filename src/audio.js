// Procedural sound effects (Web Audio, no asset files).
// Every sound here is synthesised: a few oscillators, a noise buffer and a made-up stone hall. For actual music, try
// the radio at https://blitzbaud.com. Low Tide is the one to code to.
const VOLUME = 0.55;
const MUTED_KEY = 'gc-muted';
let ctx, master, verb, noiseBuf, muted = false, prefs, AudioContextClass, rng = Math.random;

// Browsers start an AudioContext only from a user gesture, so the first pointer or key press creates it.
// prefs: { get, set } persistence for the mute switch. rng: noise source for the reverb, noise buffer and variations.
export function initAudio({ view, prefs: store, rng: source }) {
  ctx = master = verb = noiseBuf = undefined;
  prefs = store;
  rng = source;
  AudioContextClass = view.AudioContext;
  muted = prefs.get(MUTED_KEY) === '1';
  for (const type of ['pointerdown', 'keydown']) view.addEventListener(type, unlock, { passive: true });
}

function unlock() {
  if (!ctx) start();
  else if (ctx.state === 'suspended') ctx.resume();
}

function start() {
  ctx = new AudioContextClass();
  master = ctx.createGain();
  master.gain.value = muted ? 0 : VOLUME;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14; comp.ratio.value = 4;
  master.connect(comp).connect(ctx.destination);
  verb = ctx.createConvolver();
  verb.buffer = stoneHall();
  const vg = ctx.createGain();
  vg.gain.value = 0.35;
  verb.connect(vg).connect(master);
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const nd = noiseBuf.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = rng() * 2 - 1;
}

// Generated impulse response for a stone-hall reverb: decaying noise, 2.2 s. Lengths are whole samples:
// sampleRate * 2.2 is not an integer, and the buffer would be one sample shorter than the loop.
function stoneHall() {
  const len = Math.round(ctx.sampleRate * 2.2), ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (rng() * 2 - 1) * (1 - i / len) ** 3.2;
  }
  return ir;
}

export const isMuted = () => muted;
export function setMuted(m) {
  muted = m;
  prefs.set(MUTED_KEY, m ? '1' : '0');
  if (master) master.gain.value = m ? 0 : VOLUME;
}

const ready = () => ctx && ctx.state === 'running' && !muted;
const out = (node, wet = 0) => {
  node.connect(master);
  if (wet) { const g = ctx.createGain(); g.gain.value = wet; node.connect(g).connect(verb); }
};

function env(gain, t, { a, peak, d }) {
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(peak, t + a);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
}

const NOISE = { dur: 0.3, type: 'lowpass', f0: 2000, q: 1, peak: 0.5, a: 0.005, wet: 0, delay: 0 };
function noise(options) {
  if (!ready()) return;
  const { dur, type, f0, f1 = f0, q, peak, a, wet, delay } = { ...NOISE, ...options };
  const t = ctx.currentTime + delay;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(f0, t);
  f.frequency.exponentialRampToValueAtTime(Math.max(f1, 20), t + dur);
  const g = ctx.createGain();
  env(g, t, { a, peak, d: dur });
  src.connect(f).connect(g);
  out(g, wet);
  src.start(t, rng() * 1.5);
  src.stop(t + a + dur + 0.05);
}

const TONE = { type: 'sine', f0: 440, dur: 0.3, peak: 0.3, a: 0.005, wet: 0, delay: 0, detune: 0 };
function tone(options) {
  if (!ready()) return;
  const { type, f0, f1 = f0, dur, peak, a, wet, delay, detune } = { ...TONE, ...options };
  const t = ctx.currentTime + delay;
  const o = ctx.createOscillator();
  o.type = type; o.detune.value = detune;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(Math.max(f1, 20), t + a + dur);
  const g = ctx.createGain();
  env(g, t, { a, peak, d: dur });
  o.connect(g);
  out(g, wet);
  o.start(t);
  o.stop(t + a + dur + 0.05);
}

// Metallic strike: inharmonic partials.
function metal(base, { dur, peak, wet = 0.4, delay = 0 }) {
  [1, 2.76, 5.4, 8.93].forEach((r, i) =>
    tone({ type: 'sine', f0: base * r, dur: dur / (i * 0.6 + 1), peak: peak / (i + 1), wet, delay }));
}

export const sfx = {
  select: () => tone({ type: 'triangle', f0: 880, f1: 1200, dur: 0.06, peak: 0.12 }),
  place: () => {
    tone({ f0: 180, f1: 90, dur: 0.12, peak: 0.45 });
    noise({ dur: 0.05, type: 'bandpass', f0: 2400, q: 2, peak: 0.25 });
  },
  drop: () => tone({ f0: 220, f1: 110, dur: 0.08, peak: 0.12 }),
  whoosh: (dur = 0.35) => noise({ dur, type: 'bandpass', f0: 400, f1: 2400, q: 1.2, peak: 0.3, a: dur * 0.6 }),
  shing: () => {
    noise({ dur: 0.5, type: 'highpass', f0: 3000, f1: 9000, peak: 0.18, a: 0.25 });
    metal(1400, { dur: 0.8, peak: 0.12, wet: 0.5, delay: 0.25 });
  },
  slice: () => {
    noise({ dur: 0.18, type: 'bandpass', f0: 6000, f1: 1500, q: 3, peak: 0.6 });
    tone({ type: 'sawtooth', f0: 900, f1: 120, dur: 0.15, peak: 0.12 });
  },
  clang: () => {
    metal(420, { dur: 0.9, peak: 0.35, wet: 0.5 });
    noise({ dur: 0.06, type: 'highpass', f0: 4000, peak: 0.4 });
  },
  stab: () => {
    noise({ dur: 0.12, type: 'lowpass', f0: 1800, f1: 300, peak: 0.6 });
    tone({ f0: 140, f1: 60, dur: 0.18, peak: 0.5 });
  },
  thud: (heavy = 1) => {
    tone({ f0: 110 * (1.4 - heavy * 0.4), f1: 35, dur: 0.35 + heavy * 0.3, peak: 0.7 });
    noise({ dur: 0.25 + heavy * 0.3, f0: 900, f1: 80, peak: 0.5 * heavy, wet: 0.3 });
  },
  crumble: () => {
    for (let i = 0; i < 9; i++) {
      noise({
        dur: 0.08 + rng() * 0.1, type: 'bandpass', f0: 600 + rng() * 2400, q: 3, peak: 0.25,
        delay: i * 0.035 + rng() * 0.03,
      });
    }
  },
  shatter: () => {
    for (let i = 0; i < 6; i++) metal(1800 + rng() * 2500, { dur: 0.25, peak: 0.05, wet: 0.3, delay: i * 0.025 });
    noise({ dur: 0.3, type: 'highpass', f0: 3000, peak: 0.3 });
  },
  rumble: (dur = 0.8) => {
    noise({ dur, f0: 200, f1: 60, peak: 0.5, a: 0.2, wet: 0.2 });
    tone({ type: 'sawtooth', f0: 45, f1: 38, dur, peak: 0.15, a: 0.2 });
  },
  zap: () => {
    tone({ type: 'square', f0: 1800, f1: 200, dur: 0.18, peak: 0.12 });
    noise({ dur: 0.2, type: 'highpass', f0: 5000, f1: 2000, peak: 0.35, wet: 0.3 });
  },
  sizzle: (dur = 1.2) => {
    noise({ dur, type: 'highpass', f0: 3000, f1: 7000, peak: 0.18, a: 0.15, wet: 0.2 });
    noise({ dur, type: 'bandpass', f0: 500, f1: 200, q: 0.7, peak: 0.15, a: 0.2 });
  },
  boom: () => {
    tone({ f0: 90, f1: 28, dur: 1.0, peak: 0.9 });
    noise({ dur: 1.0, f0: 2500, f1: 60, peak: 0.7, wet: 0.5 });
  },
  choir: (dur = 1.4) => [261.6, 329.6, 392, 523.3].forEach((f, i) => {
    tone({ type: 'triangle', f0: f, dur, peak: 0.08, a: 0.35, wet: 0.8, detune: (i - 1.5) * 6 });
    tone({ type: 'sine', f0: f * 2, dur, peak: 0.03, a: 0.4, wet: 0.8 });
  }),
  chime: () => [880, 1108, 1318, 1760].forEach((f, i) => metal(f, { dur: 0.9, peak: 0.08, wet: 0.7, delay: i * 0.07 })),
  charge: (dur = 0.7) => {
    tone({ type: 'sawtooth', f0: 120, f1: 900, dur, peak: 0.1, a: dur * 0.8, wet: 0.3 });
    tone({ type: 'sine', f0: 240, f1: 1800, dur, peak: 0.12, a: dur * 0.8 });
  },
  fire: () => {
    tone({ type: 'square', f0: 600, f1: 90, dur: 0.35, peak: 0.12 });
    noise({ dur: 0.4, type: 'bandpass', f0: 2500, f1: 300, peak: 0.35 });
  },
  hoof: () => {
    tone({ f0: 160, f1: 70, dur: 0.15, peak: 0.6 });
    noise({ dur: 0.08, type: 'bandpass', f0: 1200, q: 2, peak: 0.4 });
  },
  neigh: () => {
    tone({ type: 'sawtooth', f0: 700, f1: 1100, dur: 0.25, peak: 0.06, wet: 0.4 });
    tone({ type: 'sawtooth', f0: 1100, f1: 500, dur: 0.45, peak: 0.06, delay: 0.25, wet: 0.4 });
  },
  check: () => {
    tone({ type: 'square', f0: 660, dur: 0.12, peak: 0.1 });
    tone({ type: 'square', f0: 440, dur: 0.2, peak: 0.1, delay: 0.14 });
  },
  gong: () => {
    metal(110, { dur: 3.5, peak: 0.6, wet: 0.9 });
    tone({ f0: 55, f1: 50, dur: 3, peak: 0.4, wet: 0.6 });
  },
  promote: () => {
    sfx.chime();
    sfx.choir(1.0);
  },
};
