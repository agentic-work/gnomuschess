// Platform detection and the help text each device gets (no Mac-only advice on phones or PCs).
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  ABOUT, BRIDGE_PORT, NO_AGENT, REPO, agentText, coachOffText, currentPlatform, detectPlatform, isHosted, isMacApp,
} from '../src/platform.js';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 ' +
  'Safari/605.1.15';
const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 ' +
  'Safari/537.36';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const CHROMEBOOK = 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 ' +
  'Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ' +
  'Mobile/15E148';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 ' +
  'Mobile Safari/537.36';

describe('detectPlatform', () => {
  /** @type {Array<[string, Parameters<typeof detectPlatform>[0], import('../src/platform.js').Platform]>} */
  const cases = [
    ['the Mac app', { ua: MAC, search: '?app=1' }, { os: 'macos', shell: 'mac-app', mobile: false }],
    ['Safari on a Mac', { ua: MAC, search: '' }, { os: 'macos', shell: 'browser', mobile: false }],
    ['iPadOS Safari, which reports a Mac but has touch', { ua: MAC, touch: 5 }, { os: 'ios', shell: 'browser',
      mobile: true }],
    ['Windows', { ua: WIN }, { os: 'windows', shell: 'browser', mobile: false }],
    ['Linux', { ua: LINUX }, { os: 'linux', shell: 'browser', mobile: false }],
    ['a Chromebook', { ua: CHROMEBOOK }, { os: 'linux', shell: 'browser', mobile: false }],
    ['an unknown browser', { ua: 'Lynx/2.9' }, { os: 'other', shell: 'browser', mobile: false }],
    ['the iOS app', { ua: IPHONE, capacitor: 'ios' }, { os: 'ios', shell: 'native', mobile: true }],
    ['the Android app', { ua: ANDROID, capacitor: 'android' }, { os: 'android', shell: 'native', mobile: true }],
    ['Chrome on Android', { ua: ANDROID }, { os: 'android', shell: 'browser', mobile: true }],
    ['Capacitor on the web', { ua: WIN, capacitor: 'web' }, { os: 'windows', shell: 'browser', mobile: false }],
    ['nothing known', undefined, { os: 'other', shell: 'browser', mobile: false }],
  ];
  for (const [what, context, want] of cases) {
    test(`recognises ${what}`, () => assert.deepEqual(detectPlatform(context), want));
  }
});

test('isMacApp looks for the app=1 query parameter only', () => {
  assert.deepEqual(['?app=1', '?x=2&app=1', '?app=10', '?myapp=1', ''].map(isMacApp), [true, true, false, false,
    false]);
});

test('isHosted is true only for a VITE_HOSTED=1 build', () => {
  assert.deepEqual([{ VITE_HOSTED: '1' }, { VITE_HOSTED: '0' }, {}, undefined].map(isHosted), [true, false, false,
    false]);
});

describe('currentPlatform', () => {
  const saved = Object.fromEntries(['navigator', 'location', 'Capacitor'].map(k => [k,
    Object.getOwnPropertyDescriptor(globalThis, k)]));
  afterEach(() => {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (/** @type {Record<string, unknown>} */ (globalThis))[k];
    }
  });
  /** @param {Record<string, unknown>} values */
  const stub = values => {
    for (const [k, v] of Object.entries(values)) {
      Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    }
  };

  test('reads the user agent, query and touch points of this page', () => {
    stub({ navigator: { userAgent: MAC, maxTouchPoints: 0 }, location: { search: '?app=1' } });
    assert.deepEqual(currentPlatform(), { os: 'macos', shell: 'mac-app', mobile: false });
  });

  test('asks Capacitor for the native platform when it is there', () => {
    stub({ navigator: { userAgent: IPHONE, maxTouchPoints: 5 }, location: { search: '' },
      Capacitor: { getPlatform: () => 'ios' } });
    assert.deepEqual(currentPlatform(), { os: 'ios', shell: 'native', mobile: true });
  });
});

describe('agentText', () => {
  test('names the agents that were found', () => {
    assert.equal(agentText(detectPlatform({ ua: MAC }), [{ name: 'Codex CLI' }, { name: 'Gemini CLI' }]),
      'Found: Codex CLI, Gemini CLI. Pick one as the Opponent above.');
  });

  test('without agents, tells desktops to sign in and run the bridge, and phones to pair over the LAN', () => {
    assert.equal(NO_AGENT, 'No AI coding agent CLI found (Claude Code, Codex CLI or Gemini CLI)');
    const desktop = agentText(detectPlatform({ ua: WIN }), []), phone = agentText(detectPlatform({ ua: ANDROID,
      capacitor: 'android' }), []);
    assert.equal(desktop, `${NO_AGENT}. Sign in to one of them on this computer and run npm run bridge.`);
    assert.ok(phone.startsWith(`${NO_AGENT}. `) && phone.includes('npm run bridge -- --lan'), phone);
  });

  test('on a hosted page points to the repository', () => {
    const hosted = agentText(detectPlatform({ ua: WIN }), [], { hosted: true });
    assert.ok(hosted.startsWith(`${NO_AGENT} here:`) && hosted.includes(REPO) && hosted.includes('npm run bridge'),
      hosted);
  });
});

describe('coachOffText', () => {
  test('the Mac app shows the reason the on-device model gave', () => {
    assert.equal(coachOffText(detectPlatform({ ua: MAC, search: '?app=1' }), 'Switch it on: System Settings'),
      'Switch it on: System Settings');
  });

  test('a Mac browser is told how to start the coach', () => {
    assert.match(coachOffText(detectPlatform({ ua: MAC }), 'x'), /npm run coach/);
  });

  /** @type {Array<[string, string]>} */
  const devices = [[WIN, 'Windows'], [LINUX, 'Linux'], [IPHONE, 'this iPhone or iPad'], [ANDROID,
    'this Android device'], ['Lynx/2.9', 'this device']];
  for (const [ua, device] of devices) {
    test(`${device} gets engine answers and no Mac-only advice`, () => {
      const t = coachOffText(detectPlatform({ ua }), 'System Settings > Apple Intelligence');
      assert.equal(t,
        `Gnomus AI chat needs a Mac with Apple Intelligence, so on ${device} the coach answers from the engine.`);
    });
  }
});

test('ABOUT links gnomus.ai only', () => {
  assert.deepEqual(ABOUT.map(a => a.url), ['https://gnomus.ai']);
});

test('the bridge port is the documented default', () => assert.equal(BRIDGE_PORT, 5198));
