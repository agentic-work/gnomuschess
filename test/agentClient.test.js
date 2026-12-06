// The browser side of the agent bridge (src/agentClient.js): pairing rules, storage, and its HTTP calls.
// localStorage and fetch are in-memory fakes; the module reads localStorage once, at import.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

/** @type {Map<string, string>} */
const mem = new Map();
globalThis.localStorage = /** @type {Storage} */ (/** @type {unknown} */ ({
  getItem: (/** @type {string} */ k) => mem.get(k) ?? null,
  setItem: (/** @type {string} */ k, /** @type {string} */ v) => { mem.set(k, String(v)); },
  removeItem: (/** @type {string} */ k) => { mem.delete(k); },
}));
const { askAgentMove, consumePairingLink, eitherSignal, listAgents, openStorage,
  pair } = await import('../src/agentClient.js');

const yes = { confirmSwitch: () => true }, no = { confirmSwitch: () => false };
const realFetch = globalThis.fetch;
/** @type {Array<[string, RequestInit]>} */
let calls = [];
/** @param {() => Response | Promise<Response>} reply */
const fakeFetch = reply => {
  globalThis.fetch = /** @type {typeof fetch} */ (async (input, init = {}) => {
    calls.push([String(input), init]);
    return reply();
  });
};
/** @param {string} name @param {unknown} value */
const stubGlobal = (name, value) =>
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
beforeEach(() => { mem.clear(); calls = []; fakeFetch(() => Response.json({ agents: [] })); });
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const name of ['location', 'confirm']) delete (/** @type {Record<string, unknown>} */ (globalThis))[name];
});

describe('pair', () => {
  test('a pairing link stores the bridge origin and its token', () => {
    assert.equal(pair('http://x/?bridge=http://192.0.2.7:5198/&token=abc', yes), true);
    assert.deepEqual([...mem], [['gc-bridge', 'http://192.0.2.7:5198'], ['gc-token', 'abc']]);
  });

  test('a link to a new bridge without a token clears the old token, so it never reaches the new host', () => {
    pair('http://x/?bridge=http://192.0.2.7:5198&token=abc', yes);
    pair('http://x/?bridge=http://198.51.100.9:5198', yes);
    assert.deepEqual([...mem], [['gc-bridge', 'http://198.51.100.9:5198']]);
  });

  test('switching to a different host needs confirmation; refusing keeps the old pairing', () => {
    pair('http://x/?bridge=http://192.0.2.7:5198&token=abc', yes);
    assert.equal(pair('http://x/?bridge=http://evil.example:5198&token=t2', no), false);
    assert.deepEqual([...mem], [['gc-bridge', 'http://192.0.2.7:5198'], ['gc-token', 'abc']]);
  });

  test('the first pairing to a host other than the page itself also needs confirmation', () => {
    const asked = /** @type {string[]} */ ([]);
    const confirmSwitch = (/** @type {string} */ host) => { asked.push(host); return false; };
    assert.equal(pair('http://game.example/?bridge=https://attacker.example',
      { confirmSwitch, pageOrigin: 'http://game.example' }), false);
    assert.deepEqual(asked, ['attacker.example']);
    assert.equal(mem.size, 0);
  });

  test('re-pairing with the same bridge, or a bridge serving this very page, is not asked about', () => {
    const ask = { confirmSwitch: () => assert.fail('asked') };
    assert.equal(pair('http://192.0.2.7:5198/?bridge=http://192.0.2.7:5198&token=a',
      { ...ask, pageOrigin: 'http://192.0.2.7:5198' }), true);
    assert.equal(pair('http://x/?bridge=http://192.0.2.7:5198&token=b', ask), true);
    assert.equal(mem.get('gc-token'), 'b');
  });

  test('by default asks with the browser confirm dialog, and refuses where there is none', () => {
    const asked = /** @type {string[]} */ ([]);
    stubGlobal('confirm', (/** @type {string} */ text) => { asked.push(text); return true; });
    assert.equal(pair('http://x/?bridge=http://192.0.2.7:5198'), true);
    assert.deepEqual(asked, ['Pair with the agent bridge at 192.0.2.7:5198?']);
    delete (/** @type {Record<string, unknown>} */ (globalThis)).confirm;
    assert.equal(pair('http://x/?bridge=http://198.51.100.9:5198'), false);
  });

  test('only http(s) bridges are accepted, and links without a bridge do nothing', () => {
    assert.throws(() => pair('http://x/?bridge=javascript:alert(1)', yes), /http/);
    assert.throws(() => pair('http://x/?bridge=not a url', yes));
    assert.equal(pair('http://x/?token=abc', yes), false);
    assert.equal(mem.size, 0);
  });

  test('a relative link resolves against the page', () => {
    stubGlobal('location', { href: 'http://192.0.2.7:5198/', origin: 'http://192.0.2.7:5198', search: '' });
    assert.equal(pair('?bridge=http://192.0.2.7:5198&token=t'), true);
    assert.equal(mem.get('gc-token'), 't');
  });
});

describe('consumePairingLink', () => {
  /** @param {string} href */
  const page = href => { const u = new URL(href); return { href, search: u.search, origin: u.origin }; };
  const history = () => {
    const replaced = /** @type {string[]} */ ([]);
    return {
      replaced,
      state: { s: 1 },
      replaceState: (/** @type {unknown} */ state, /** @type {string} */ _title, /** @type {URL} */ url) => {
      assert.deepEqual(state, { s: 1 });
      replaced.push(String(url));
    } };
  };

  test('pairs from the address bar and then removes the bridge and token from it', () => {
    const h = history();
    const link = page('http://192.0.2.7:5198/?bridge=http://192.0.2.7:5198&token=t&theme=dark');
    assert.equal(consumePairingLink(link, h), true);
    assert.deepEqual(h.replaced, ['http://192.0.2.7:5198/?theme=dark']);
    assert.equal(mem.get('gc-token'), 't');
  });

  test('a refused or malformed link pairs nothing but is still removed from the address bar', () => {
    const refused = 'http://x/?bridge=https://attacker.example&token=t';
    const malformed = 'http://x/?bridge=javascript:alert(1)&token=t';
    for (const href of [refused, malformed]) {
      const h = history();
      assert.equal(consumePairingLink(page(href), h, no), false, href);
      assert.deepEqual(h.replaced, ['http://x/'], href);
    }
    assert.equal(mem.size, 0);
  });

  test('does nothing without a pairing link or outside a browser', () => {
    const h = history();
    assert.equal(consumePairingLink(page('http://x/?token=t'), h), false);
    assert.equal(consumePairingLink(undefined, h), false);
    assert.equal(consumePairingLink(page('http://x/?bridge=http://y'), undefined), false);
    assert.deepEqual(h.replaced, []);
  });
});

describe('openStorage', () => {
  const probe = () => {
    const log = /** @type {string[]} */ ([]);
    return { log, storage: { getItem: () => null, setItem: (/** @type {string} */ k) => { log.push(`set ${k}`); },
      removeItem: (/** @type {string} */ k) => { log.push(`remove ${k}`); } } };
  };

  test('uses the browser storage when a write to it works, leaving nothing behind', () => {
    const { log, storage } = probe();
    assert.equal(openStorage(() => storage), storage);
    assert.deepEqual(log, ['set gc-probe', 'remove gc-probe']);
  });

  for (const [why, open] of /** @type {Array<[string, () => any]>} */ ([
    ['missing', () => undefined],
    ['blocked from reading', () => { throw new DOMException('denied', 'SecurityError'); }],
    ['full or read-only', () => ({ setItem: () => { throw new DOMException('full', 'QuotaExceededError'); } })],
  ])) {
    test(`falls back to memory for this page when storage is ${why}`, () => {
      const s = openStorage(open);
      assert.equal(s.getItem('k'), null);
      s.setItem('k', 'v');
      assert.equal(s.getItem('k'), 'v');
      s.removeItem('k');
      assert.equal(s.getItem('k'), null);
    });
  }
});

describe('listAgents', () => {
  test('asks the same origin when not paired and lists only installed agents', async () => {
    fakeFetch(() => Response.json({ agents: [{ id: 'codex', status: 'ready' }, { id: 'gemini', status: 'missing' },
      { id: 'claude', status: 'installed' }] }));
    assert.deepEqual((await listAgents(false)).map(a => a.id), ['codex', 'claude']);
    assert.equal(calls[0]?.[0], '/agent/agents');
    assert.deepEqual(calls[0]?.[1].headers, {});
  });

  test('asks the paired bridge with its token', async () => {
    pair('http://x/?bridge=http://192.0.2.7:5198&token=abc', yes);
    await listAgents(false);
    assert.equal(calls[0]?.[0], 'http://192.0.2.7:5198/agent/agents');
    assert.deepEqual(calls[0]?.[1].headers, { 'X-Gnomus-Token': 'abc' });
  });

  test('in the Mac app asks the bridge on its default loopback port', async () => {
    stubGlobal('location', { search: '?app=1' });
    await listAgents(false);
    assert.equal(calls[0]?.[0], 'http://127.0.0.1:5198/agent/agents');
  });

  test('a hosted page asks nothing until it is paired', async () => {
    assert.deepEqual(await listAgents(true), []);
    assert.equal(calls.length, 0);
    pair('http://x/?bridge=http://192.0.2.7:5198', yes);
    await listAgents(true);
    assert.equal(calls.length, 1);
    await listAgents();
    assert.equal(calls.length, 2, 'a test build is not hosted');
  });

  for (const [why, reply] of /** @type {Array<[string, () => Response | Promise<Response>]>} */ ([
    ['an HTTP error', () => new Response('', { status: 401 })],
    ['no bridge running', () => Promise.reject(new TypeError('fetch failed'))],
    ['a reply without an agent list', () => Response.json({})],
  ])) {
    test(`is empty on ${why}`, async () => {
      fakeFetch(reply);
      assert.deepEqual(await listAgents(false), []);
    });
  }
});

describe('askAgentMove', () => {
  test('posts the game as JSON with the token and returns the move', async () => {
    pair('http://x/?bridge=http://192.0.2.7:5198&token=abc', yes);
    fakeFetch(() => Response.json({ uci: 'e7e5', san: 'e5', agent: 'codex' }));
    assert.deepEqual(await askAgentMove('codex', 'FEN', ['e2e4']), { uci: 'e7e5', san: 'e5', agent: 'codex' });
    const [url, init] = /** @type {[string, RequestInit]} */ (calls[0]);
    assert.equal(url, 'http://192.0.2.7:5198/agent/move');
    assert.equal(init.method, 'POST');
    assert.deepEqual(init.headers, { 'Content-Type': 'application/json', 'X-Gnomus-Token': 'abc' });
    assert.deepEqual(JSON.parse(String(init.body)), { agent: 'codex', fen: 'FEN', moves: ['e2e4'] });
    assert.ok(init.signal instanceof AbortSignal);
  });

  test('a refused move throws the bridge\'s reason, or the status text when there is none', async () => {
    fakeFetch(() => Response.json({ error: 'the agent is still thinking about another move' }, { status: 429 }));
    await assert.rejects(askAgentMove('codex', 'FEN', []),
      { message: 'the agent is still thinking about another move' });
    fakeFetch(() => new Response('<html>', { status: 502, statusText: 'Bad Gateway' }));
    await assert.rejects(askAgentMove('codex', 'FEN', []), { message: 'Bad Gateway' });
  });

  test('the caller\'s signal cancels the request', async () => {
    const ac = new AbortController();
    await askAgentMove('codex', 'FEN', [], { signal: ac.signal });
    const sent = /** @type {AbortSignal} */ (calls[0]?.[1].signal);
    assert.equal(sent.aborted, false);
    ac.abort();
    assert.equal(sent.aborted, true);
  });
});

describe('eitherSignal', () => {
  const abortsWithTheSecond = () => {
    const a = new AbortController(), b = new AbortController();
    const s = eitherSignal(a.signal, b.signal);
    assert.equal(s.aborted, false);
    b.abort('second');
    assert.deepEqual([s.aborted, s.reason], [true, 'second']);
  };

  const abortedAtOnceWhenAnInputAlreadyIs = () => {
    const a = new AbortController(), b = new AbortController();
    a.abort('first');
    const s = eitherSignal(a.signal, b.signal);
    assert.deepEqual([s.aborted, s.reason], [true, 'first']);
  };
  /** @param {() => void} behaviour */
  const withoutAbortSignalAny = behaviour => () => {
    const any = AbortSignal.any;
    try {
      Object.defineProperty(AbortSignal, 'any', { value: undefined, configurable: true, writable: true });
      behaviour();
    } finally {
      Object.defineProperty(AbortSignal, 'any', { value: any, configurable: true, writable: true });
    }
  };
  /** @type {Array<[string, () => void]>} */
  const behaviours = [
    ['aborts when either signal does', abortsWithTheSecond],
    ['an already-aborted input gives an aborted signal', abortedAtOnceWhenAnInputAlreadyIs],
  ];
  for (const [name, behaviour] of behaviours) {
    test(name, behaviour);
    test(`${name}, also where AbortSignal.any is missing (older WebViews)`, withoutAbortSignalAny(behaviour));
  }
});
