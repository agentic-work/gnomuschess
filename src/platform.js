// Which device and shell the game runs in, and the help text that is true there.
// NO_AGENT and ABOUT wording is shared with the ports and native apps (ports/SPEC.md).
/** @typedef {'macos' | 'ios' | 'android' | 'windows' | 'linux' | 'other'} Os */
/** @typedef {'mac-app' | 'native' | 'browser'} Shell */
/** @typedef {{ os: Os, shell: Shell, mobile: boolean }} Platform */

export const NO_AGENT = 'No AI coding agent CLI found (Claude Code, Codex CLI or Gemini CLI)';

export const REPO = 'https://github.com/agentic-work/gnomuschess';

// The agent bridge's default port (server/bridge.js), which the macOS app reaches on loopback.
export const BRIDGE_PORT = 5198;

export const ABOUT = [
  { name: 'gnomus.ai', url: 'https://gnomus.ai', line: 'What do you want to make?' },
];

// A hosted web build (VITE_HOSTED=1, e.g. the demo on gnomus.ai) has no local coach or agent bridge behind
// it, so it does not probe for them; the UI points to the repo instead.
/** @param {Record<string, unknown> | undefined} env the build's import.meta.env (undefined outside Vite) */
export const isHosted = env => env?.VITE_HOSTED === '1';
export const HOSTED = isHosted(import.meta.env);

// Gnomus Chess.app loads the game with ?app=1.
/** @param {string} search a location.search string */
export const isMacApp = search => /[?&]app=1\b/.test(search);

/** @type {Array<[RegExp, Os]>} */
const OS_BY_USER_AGENT = [
  [/Android/, 'android'], [/iPhone|iPad|iPod/, 'ios'], [/Macintosh|Mac OS X/, 'macos'], [/Windows/, 'windows'],
  [/Linux|X11|CrOS/, 'linux'],
];

/** @param {string} ua @param {number} touch */
function osOf(ua, touch) {
  const os = OS_BY_USER_AGENT.find(([re]) => re.test(ua))?.[1] ?? 'other';
  // iPadOS Safari reports a Mac user agent; only touch tells it apart.
  return os === 'macos' && touch > 1 ? 'ios' : os;
}

/**
 * shell: mac-app (Gnomus Chess.app), native (iOS / Android app), browser.
 * @param {{ ua?: string, search?: string, capacitor?: string | undefined, touch?: number }} [context]
 * @returns {Platform}
 */
export function detectPlatform({ ua = '', search = '', capacitor = '', touch = 0 } = {}) {
  if (capacitor === 'ios' || capacitor === 'android') return { os: capacitor, shell: 'native', mobile: true };
  const os = osOf(ua, touch);
  return { os, shell: isMacApp(search) ? 'mac-app' : 'browser', mobile: os === 'ios' || os === 'android' };
}

/** @typedef {{ Capacitor?: { getPlatform?: () => string } }} CapacitorGlobal */
/** @returns {Platform} */
export const currentPlatform = () => detectPlatform({
  ua: navigator.userAgent, search: location.search, touch: navigator.maxTouchPoints,
  capacitor: /** @type {CapacitorGlobal} */ (globalThis).Capacitor?.getPlatform?.(),
});

/**
 * hosted: a web build served from a website, with no bridge on its origin (VITE_HOSTED=1).
 * @param {Platform} p @param {ReadonlyArray<{ name: string }>} agents @param {{ hosted?: boolean }} [options]
 */
export function agentText(p, agents, { hosted = false } = {}) {
  if (agents.length) return `Found: ${agents.map(a => a.name).join(', ')}. Pick one as the Opponent above.`;
  if (hosted) {
    return `${NO_AGENT} here: this page runs on a website. To play your own agent, clone ${REPO} and run ` +
      'npm run dev and npm run bridge on your computer.';
  }
  return `${NO_AGENT}. ${p.mobile
    ? 'To play an AI coding agent from this device, run npm run bridge -- --lan on your computer and paste the ' +
      'pairing link it prints below.'
    : 'Sign in to one of them on this computer and run npm run bridge.'}`;
}

/** @type {Partial<Record<Os, string>>} */
const DEVICE_NAME = { ios: 'this iPhone or iPad', android: 'this Android device', windows: 'Windows', linux: 'Linux' };

/** reason: what the Apple Intelligence bridge said. Only Macs can run it. @param {Platform} p @param {string} reason */
export function coachOffText(p, reason) {
  if (p.shell === 'mac-app') return reason;
  if (p.os === 'macos') {
    return 'Gnomus AI chat runs on this Mac through Apple Intelligence: open Gnomus Chess.app, or run npm run coach ' +
      'for the browser. Until then the coach answers from the engine.';
  }
  const device = DEVICE_NAME[p.os] ?? 'this device';
  return `Gnomus AI chat needs a Mac with Apple Intelligence, so on ${device} the coach answers from the engine.`;
}
