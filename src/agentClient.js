// Talks to the agent bridge (server/bridge.js) so an AI coding agent CLI on the user's computer can play.
// Same origin by default (Vite proxy or the bridge serving the game); phones and app shells pair with
// ?bridge=http://<computer>:5198&token=<token>, which is remembered.
import { BRIDGE_PORT, HOSTED, isMacApp } from './platform.js';

/** @typedef {Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>} KeyValueStorage */
/** @typedef {{ id: string, name: string, status: 'ready' | 'installed' | 'missing', active: boolean }} AgentInfo */
/** @typedef {{ uci: string, san: string, agent: string }} AgentMove */

const BRIDGE_KEY = 'gc-bridge';
const TOKEN_KEY = 'gc-token';
const PROBE_KEY = 'gc-probe';
const LIST_TIMEOUT_MS = 8000;
// Longer than the bridge's whole move budget (MOVE_BUDGET_MS in server/agents.js), so the bridge gives up first.
const MOVE_TIMEOUT_MS = 150_000;

/** @returns {KeyValueStorage} */
function memoryStorage() {
  /** @type {Map<string, string>} */
  const memory = new Map();
  return {
    getItem: key => memory.get(key) ?? null,
    setItem: (key, value) => { memory.set(key, value); },
    removeItem: key => { memory.delete(key); },
  };
}

/**
 * The storage the pairing is kept in: localStorage when it works, otherwise memory for this page only.
 * Reading localStorage, or writing to it, throws in sandboxed frames and some private modes and WebViews.
 * @param {() => KeyValueStorage | undefined} open
 * @returns {KeyValueStorage}
 */
export function openStorage(open) {
  try {
    const storage = open();
    if (storage) {
      storage.setItem(PROBE_KEY, PROBE_KEY);
      storage.removeItem(PROBE_KEY);
      return storage;
    }
  } catch {
    // Blocked storage is an expected environment, not a failure: the memory store below takes its place.
  }
  return memoryStorage();
}

const store = openStorage(() => globalThis.localStorage);

/** @param {string} host */
const askToPair = host => globalThis.confirm?.(`Pair with the agent bridge at ${host}?`) ?? false;

/**
 * The bridge a pairing link names, or null when it names none. Throws unless the bridge is http(s).
 * @param {string} link
 */
function readPairingLink(link) {
  const params = new URL(link, globalThis.location?.href).searchParams;
  const bridge = params.get('bridge');
  if (!bridge) return null;
  const url = new URL(bridge);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('a bridge link must be http(s)');
  return { origin: url.origin, host: url.host, token: params.get('token') };
}

/**
 * Pairing links come from `npm run bridge -- --lan`. Only http(s) bridges are accepted, and a link always
 * replaces the bridge and the token together, so a stored token is never sent to a different host.
 * Any bridge other than the paired one (or, before the first pairing, the page's own origin) is trusted only
 * after confirmSwitch says yes; a link pasted by hand passes () => true. Returns true when it paired.
 * @param {string} link
 * @param {{ confirmSwitch?: (host: string) => boolean, pageOrigin?: string | undefined }} [options]
 */
export function pair(link, { confirmSwitch = askToPair, pageOrigin = globalThis.location?.origin } = {}) {
  const bridge = readPairingLink(link);
  if (!bridge) return false;
  const trusted = store.getItem(BRIDGE_KEY) ?? pageOrigin;
  if (bridge.origin !== trusted && !confirmSwitch(bridge.host)) return false;
  store.setItem(BRIDGE_KEY, bridge.origin);
  if (bridge.token) store.setItem(TOKEN_KEY, bridge.token); else store.removeItem(TOKEN_KEY);
  return true;
}

/**
 * A pairing link opened in the browser: pair, then drop bridge and token from the address bar and history.
 * @param {Pick<Location, 'href' | 'search' | 'origin'> | undefined} [where]
 * @param {Pick<History, 'state' | 'replaceState'> | undefined} [history]
 * @param {{ confirmSwitch?: (host: string) => boolean }} [options]
 */
export function consumePairingLink(where = globalThis.location, history = globalThis.history, options = {}) {
  if (!where || !history || !/[?&]bridge=/.test(where.search)) return false;
  let paired = false;
  try {
    paired = pair(where.href, { ...options, pageOrigin: where.origin });
  } catch {
    // A malformed or non-http(s) link pairs nothing; it is still removed from the address bar below.
  }
  const clean = new URL(where.href);
  clean.searchParams.delete('bridge');
  clean.searchParams.delete('token');
  history.replaceState(history.state, '', clean);
  return paired;
}

consumePairingLink();

// The macOS app is served by its own coach server, so it reaches the bridge on its default port.
const MAC_APP_BRIDGE = `http://127.0.0.1:${BRIDGE_PORT}`;
const base = () => store.getItem(BRIDGE_KEY) ?? (isMacApp(globalThis.location?.search ?? '') ? MAC_APP_BRIDGE : '');
/** @param {Record<string, string>} [extra] @returns {Record<string, string>} */
function headers(extra = {}) {
  const token = store.getItem(TOKEN_KEY);
  return token ? { ...extra, 'X-Gnomus-Token': token } : extra;
}

/**
 * Agents the bridge can run; none when it cannot be reached.
 * @param {boolean} [hosted]
 * @returns {Promise<AgentInfo[]>}
 */
export async function listAgents(hosted = HOSTED) {
  if (hosted && !store.getItem(BRIDGE_KEY)) return []; // nothing to ask on a website's own origin
  try {
    const signal = AbortSignal.timeout(LIST_TIMEOUT_MS);
    const r = await fetch(`${base()}/agent/agents`, { headers: headers(), signal });
    if (!r.ok) return [];
    /** @type {{ agents: AgentInfo[] }} */
    const body = await r.json();
    return body.agents.filter(a => a.status !== 'missing');
  } catch {
    // No bridge running (or not reachable from this device) means no agent opponents, which the UI explains.
    return [];
  }
}

/**
 * Aborts when either signal does (AbortSignal.any is missing in older WebViews).
 * @param {AbortSignal} a
 * @param {AbortSignal} b
 */
export function eitherSignal(a, b) {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([a, b]);
  const both = new AbortController();
  // An 'abort' event fires once, so a signal that has already fired would never reach a listener.
  const done = [a, b].find(s => s.aborted);
  if (done) both.abort(done.reason);
  else for (const s of [a, b]) s.addEventListener('abort', () => both.abort(s.reason), { once: true });
  return both.signal;
}

/**
 * signal: lets the game cancel a move it no longer wants (new game, undo); the bridge then stops the agent.
 * @param {string} agent @param {string} fen @param {string[]} moves @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<AgentMove>}
 */
export async function askAgentMove(agent, fen, moves, { signal } = {}) {
  const timeout = AbortSignal.timeout(MOVE_TIMEOUT_MS);
  const r = await fetch(`${base()}/agent/move`, {
    method: 'POST',
    headers: headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ agent, fen, moves }),
    signal: signal ? eitherSignal(signal, timeout) : timeout,
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || r.statusText);
  return body;
}
