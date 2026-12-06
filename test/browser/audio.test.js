// Procedural sound (src/audio.js) on a recording Web Audio fake: unlocking, muting and what each effect schedules.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { initAudio, isMuted, setMuted, sfx } from '../../src/audio.js';
import { FakeAudioContext, seededRandom } from './support.js';

let view, saved;
function start(prefs = {}) {
  saved = { ...prefs };
  const target = new EventTarget();
  view = {
    AudioContext: FakeAudioContext,
    listeners: [],
    addEventListener(type, listener, options) {
      view.listeners.push([type, options]);
      target.addEventListener(type, listener, options);
    },
    dispatch: type => target.dispatchEvent(new Event(type)),
  };
  initAudio({ view, prefs: { get: k => saved[k] ?? null, set: (k, v) => { saved[k] = v; } }, rng: seededRandom(5) });
}
const gesture = (type = 'pointerdown') => view.dispatch(type);
const context = () => FakeAudioContext.instances.at(-1);
const master = () => context().destination.inputs[0].inputs[0];

beforeEach(() => { FakeAudioContext.instances.length = 0; start(); });

test('no audio context exists until the first pointer or key press, as browsers require', () => {
  sfx.select();
  assert.equal(FakeAudioContext.instances.length, 0);
  assert.deepEqual(view.listeners, [['pointerdown', { passive: true }], ['keydown', { passive: true }]]);
  gesture('keydown');
  assert.equal(FakeAudioContext.instances.length, 1);
  gesture();
  assert.equal(FakeAudioContext.instances.length, 1, 'one context for the page');
});

test('the first gesture builds master gain -> compressor -> speakers, plus a decaying stone-hall reverb', () => {
  gesture();
  assert.equal(master().kind, 'gain');
  assert.equal(master().gain.value, 0.55);
  assert.equal(context().destination.inputs[0].kind, 'compressor');
  sfx.gong();
  const reverbBus = master().inputs.find(n => n.kind === 'gain' && n.inputs[0]?.kind === 'convolver');
  const reverb = reverbBus.inputs[0];
  assert.equal(reverb.buffer.length, 220, '2.2 s at the fake 100 Hz sample rate');
  const channel = reverb.buffer.getChannelData(0);
  const energy = samples => samples.reduce((sum, x) => sum + x * x, 0);
  assert.equal(energy(channel.slice(0, 50)) > energy(channel.slice(170)), true, 'the tail decays');
  assert.equal(reverb.inputs.length > 0, true, 'wet sounds feed the reverb');
});

test('a gesture resumes a suspended context and leaves a running one alone', () => {
  gesture();
  gesture();
  assert.equal(context().resumes, 0);
  context().state = 'suspended';
  gesture();
  assert.equal(context().resumes, 1);
  assert.equal(context().state, 'running');
});

test('muting silences the master gain at once and is remembered; unmuting restores the volume', () => {
  gesture();
  setMuted(true);
  assert.deepEqual([isMuted(), master().gain.value, saved['gc-muted']], [true, 0, '1']);
  setMuted(false);
  assert.deepEqual([isMuted(), master().gain.value, saved['gc-muted']], [false, 0.55, '0']);
});

test('a saved mute holds from the start, before any context exists', () => {
  start({ 'gc-muted': '1' });
  assert.equal(isMuted(), true);
  setMuted(true);
  gesture();
  assert.equal(master().gain.value, 0);
});

test('nothing plays while muted or while the context is not running', () => {
  gesture();
  setMuted(true);
  sfx.boom();
  context().state = 'suspended';
  setMuted(false);
  sfx.boom();
  assert.deepEqual(context().started, []);
});

test('every effect schedules sound', () => {
  gesture();
  for (const [name, play] of Object.entries(sfx)) {
    const before = context().started.length;
    play();
    assert.equal(context().started.length > before, true, name);
  }
});

test('effects take optional durations, and a staggered effect starts each beat later than the last', () => {
  gesture();
  const plays = [
    () => sfx.whoosh(1), () => sfx.rumble(2), () => sfx.sizzle(0.5), () => sfx.choir(3), () => sfx.charge(0.2),
    () => sfx.thud(0.5),
  ];
  for (const play of plays) {
    const before = context().started.length;
    play();
    assert.ok(context().started.length > before, `${play} started no sound`);
  }
  context().started.length = 0;
  sfx.chime();
  const starts = context().started.map(([, at]) => at);
  assert.deepEqual(starts, [...starts].sort((a, b) => a - b));
  assert.ok(starts.at(-1) > starts[0], `the chime's notes all start at ${starts[0]}`);
});
