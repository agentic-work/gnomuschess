// HTTP-level tests for server/bridge.js, including its security behaviour. Weaken none of these.
// The fake machine's `run` stands in for the agent CLI.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { connect } from 'node:net';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createBridge, lanAddresses, parsePort, startBridge } from '../server/bridge.js';
import { loopbackOnly } from '../server/devProxy.js';
import viteConfig from '../vite.config.js';

/** @typedef {import('node:http').Server} Server */
/** @typedef {import('../server/agents.js').Machine} Machine */
/** @typedef {import('../server/agents.js').RunAgent} RunAgent */

const root = mkdtempSync(join(tmpdir(), 'gc-web-'));
writeFileSync(join(root, 'index.html'), '<h1>gnomus</h1>');
writeFileSync(join(root, 'f.woff2'), 'x');
writeFileSync(join(root, 'notes.unknown'), 'x');
const BIN = join('/', 'bin');
/** @type {Partial<Machine>} */
const machine = {
  platform: 'linux',
  env: { PATH: BIN, HOME: join('/', 'home', 'u'), OPENAI_API_KEY: 'sk-test' },
  isExec: p => p === join(BIN, 'codex'),
  exists: () => false,
  run: async () => 'MOVE: e5',
};
const LOCAL = { Origin: 'http://localhost:5173' };

/** @type {Server[]} */
const servers = [];
/** @param {Server} srv @returns {Promise<Server>} */
const listen = srv => new Promise(ready => { servers.push(srv); srv.listen(0, '127.0.0.1', () => ready(srv)); });
/** @param {Server} srv */
const portOf = srv => /** @type {import('node:net').AddressInfo} */ (srv.address()).port;
/** @param {Server} srv @param {string} p */
const url = (srv, p) => `http://127.0.0.1:${portOf(srv)}${p}`;
/** @param {Partial<Machine>} host @param {string} [token] */
const bridge = (host, token) => listen(createBridge({ host, root, token }));

let open = /** @type {Server} */ (/** @type {unknown} */ (null));
let locked = open;
before(async () => {
  open = await bridge(machine);
  locked = await bridge(machine, 'sekret');
});
after(() => {
  for (const srv of servers) srv.close();
  rmSync(root, { recursive: true, force: true });
});

/** @param {Server} srv @param {unknown} body @param {Record<string, string>} [headers] */
const post = (srv, body, headers = LOCAL) => fetch(url(srv, '/agent/move'), {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

/** A fake agent whose first run stays pending until released (or aborted); later runs answer at once. */
function heldRun() {
  /** @type {(value: string) => void} */
  let release = () => {};
  /** @type {(value?: unknown) => void} */
  let markStarted = () => {};
  /** @type {(value?: unknown) => void} */
  let markAborted = () => {};
  const started = new Promise(r => { markStarted = r; });
  const aborted = new Promise(r => { markAborted = r; });
  let calls = 0;
  /** @type {RunAgent} */
  const run = (_argv, { signal }) => (++calls > 1 ? Promise.resolve('MOVE: e5') : new Promise((resolve, reject) => {
    release = resolve;
    signal?.addEventListener('abort', () => { markAborted(); reject(new Error('cancelled')); });
    markStarted();
  }));
  return { run, started, aborted, release: () => release('MOVE: e5') };
}

describe('agent API', () => {
  test('GET /agent/agents lists detection results without local paths', async () => {
    const { agents } = await (await fetch(url(open, '/agent/agents'))).json();
    assert.equal(agents.find((/** @type {{ id: string }} */ a) => a.id === 'codex').status, 'ready');
    assert.equal(agents.find((/** @type {{ id: string }} */ a) => a.id === 'gemini').status, 'missing');
    assert.equal('path' in agents[0], false, 'local paths are not exposed');
  });

  test('POST /agent/move returns a validated move', async () => {
    const r = await post(open, { agent: 'codex', moves: ['e2e4'] });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { uci: 'e7e5', san: 'e5', agent: 'codex' });
  });

  test('illegal history is a 400, an unknown agent a 503', async () => {
    assert.equal((await post(open, { agent: 'codex', moves: ['e2e5'] })).status, 400);
    assert.equal((await post(open, { agent: 'gemini', moves: [] })).status, 503);
  });

  test('a bad FEN is a 400; an agent run that keeps failing is a 502 with its reason', async () => {
    assert.equal((await post(open, { agent: 'codex', fen: 'not a fen', moves: [] })).status, 400);
    const crash = await bridge({ ...machine, run: async () => { throw new Error('timed out'); } });
    const r = await post(crash, { agent: 'codex', moves: [] });
    assert.equal(r.status, 502);
    assert.equal((await r.json()).error, 'codex did not answer with a legal move (timed out)');
  });

  test('unknown agent routes are a 404', async () => {
    assert.equal((await fetch(url(open, '/agent/nothing'))).status, 404);
  });

  test('an OPTIONS preflight is answered before the token check', async () => {
    const r = await fetch(url(locked, '/agent/move'),
      { method: 'OPTIONS', headers: { Origin: 'https://phone.example' } });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://phone.example');
    assert.equal(r.headers.get('access-control-allow-headers'), 'Content-Type, X-Gnomus-Token');
  });
});

describe('request validation', () => {
  test('non-JSON posts are refused (blocks cross-site form posts)', async () => {
    const headers = { 'Content-Type': 'text/plain', ...LOCAL };
    const r = await fetch(url(open, '/agent/move'), { method: 'POST', headers, body: '{}' });
    assert.equal(r.status, 415);
  });

  const SHAPE = 'expected {agent, fen?, moves: [uci...]}';
  for (const [body, error] of [
    ['null', SHAPE], ['[]', SHAPE], ['{"agent":"codex","moves":[1]}', SHAPE],
    ['{"agent":"codex","moves":[],"fen":7}', SHAPE],
    ['{"moves":[]}', SHAPE], ['{oops', 'bad JSON'],
  ]) {
    test(`the body ${body} is a 400 (${error}) and the bridge keeps running`, async () => {
      const headers = { 'Content-Type': 'application/json', ...LOCAL };
      const r = await fetch(url(open, '/agent/move'), { method: 'POST', headers, body });
      assert.deepEqual([r.status, await r.json()], [400, { error }]);
      assert.equal((await post(open, { agent: 'codex', moves: ['e2e4'] })).status, 200);
    });
  }

  test('a body over 16 KiB is a 413', async () => {
    const r = await post(open, { agent: 'codex', moves: Array(4000).fill('e2e4') });
    assert.equal(r.status, 413);
  });

  /** A move request of exactly `chars` characters, padded with a field the bridge ignores. @param {number} chars */
  const bodyOf = chars => {
    const bare = JSON.stringify({ agent: 'codex', moves: ['e2e4'], pad: '' });
    return JSON.stringify({ agent: 'codex', moves: ['e2e4'], pad: 'x'.repeat(chars - bare.length) });
  };
  for (const [chars, status] of [[16384, 200], [16385, 413]]) {
    test(`a body of ${chars} characters is a ${status}`, async () => {
      const body = bodyOf(chars);
      assert.equal(body.length, chars);
      const headers = { 'Content-Type': 'application/json', ...LOCAL };
      const r = await fetch(url(open, '/agent/move'), { method: 'POST', headers, body });
      assert.equal(r.status, status);
    });
  }
});

describe('origin and host checks', () => {
  test('without a token only local pages and app shells may call the bridge cross-origin', async () => {
    const evil = await post(open, { agent: 'codex', moves: [] }, { Origin: 'https://evil.example' });
    assert.equal(evil.status, 403);
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
    const local = ['http://localhost:5173', 'http://127.0.0.1:5199', 'http://[::1]:5199', 'capacitor://localhost',
      'https://localhost'];
    for (const origin of local) {
      const r = await fetch(url(open, '/agent/agents'), { headers: { Origin: origin } });
      assert.equal(r.status, 200, origin);
      assert.equal(r.headers.get('access-control-allow-origin'), origin);
    }
  });

  test('without a token a POST must carry an Origin', async () => {
    const r = await post(open, { agent: 'codex', moves: [] }, {});
    assert.equal(r.status, 403);
    assert.equal((await fetch(url(open, '/agent/agents'))).status, 200, 'a plain GET (curl) still works');
  });

  test('token mode requires the token, and then accepts any origin', async () => {
    assert.equal((await fetch(url(locked, '/agent/agents'))).status, 401);
    assert.equal((await fetch(url(locked, '/agent/agents'), { headers: { 'X-Gnomus-Token': 'sekret' } })).status, 200);
    assert.equal((await post(locked, { agent: 'codex', moves: [] }, { 'X-Gnomus-Token': 'nope' })).status, 401);
    assert.equal((await post(locked, { agent: 'codex', moves: ['e2e4'] }, { 'X-Gnomus-Token': 'sekret' })).status, 200,
      'no Origin needed');
    const fromThePhone = { 'X-Gnomus-Token': 'sekret', Origin: 'http://192.0.2.7:5198' };
    assert.equal((await post(locked, { agent: 'codex', moves: ['e2e4'] }, fromThePhone)).status, 200);
  });
});

describe('the Vite dev proxy to the bridge', () => {
  /** @param {string | undefined} remoteAddress @returns {any} */
  const caller = remoteAddress => ({ socket: { remoteAddress }, headers: { ...LOCAL } });

  test('refuses a caller from the network, even one that sends a local Origin', () => {
    for (const address of ['192.168.1.20', '10.0.0.5', '::ffff:192.168.1.20', 'fe80::1', '::10', undefined]) {
      assert.equal(loopbackOnly(caller(address)), false, String(address));
    }
  });

  test('lets a caller on this computer through', () => {
    for (const address of ['127.0.0.1', '127.0.0.2', '::1', '::ffff:127.0.0.1']) {
      assert.equal(loopbackOnly(caller(address)), undefined, address);
    }
  });

  for (const route of ['/agent', '/coach']) {
    test(`guards the ${route} route of the dev server`, () => {
      const proxied = /** @type {import('vite').ProxyOptions} */ (viteConfig.server?.proxy?.[route]);
      assert.equal(proxied.bypass, loopbackOnly);
    });
  }
});

describe('static files', () => {
  test('are served from root, never outside it', async () => {
    const secret = `gc-secret-${process.pid}.txt`;
    writeFileSync(join(root, '..', secret), 'secret');
    try {
      const escape = await fetch(url(open, `/%2e%2e%2f${secret}`));
      assert.deepEqual([escape.status, await escape.text()], [404, 'not found']);
    } finally {
      rmSync(join(root, '..', secret), { force: true });
    }
    assert.equal(await (await fetch(url(open, '/'))).text(), '<h1>gnomus</h1>');
    assert.equal((await fetch(url(open, '/%2e%2e/%2e%2e/etc/passwd'))).status, 404);
    assert.equal((await fetch(url(open, '/missing.js'))).status, 404);
    assert.equal((await fetch(url(open, '/%E0%A4%A'))).status, 400, 'malformed escapes do not crash the server');
  });

  test('HEAD works, fonts get their type, unknown types are octet-stream', async () => {
    const head = await fetch(url(open, '/'), { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal((await fetch(url(open, '/f.woff2'))).headers.get('content-type'), 'font/woff2');
    assert.equal((await fetch(url(open, '/notes.unknown'))).headers.get('content-type'), 'application/octet-stream');
  });

  test('other methods, or a bridge with no web root, get a 404', async () => {
    assert.equal((await fetch(url(open, '/'), { method: 'DELETE' })).status, 404);
    const bare = await listen(createBridge({ host: machine }));
    assert.equal((await fetch(url(bare, '/'))).status, 404);
  });

  test('every response forbids sniffing and framing', async () => {
    for (const p of ['/', '/agent/agents', '/missing.js']) {
      const r = await fetch(url(open, p));
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff', p);
      assert.equal(r.headers.get('x-frame-options'), 'DENY', p);
      assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'none'", p);
    }
  });
});

// Raw HTTP so tests can send what fetch() will not: a foreign Host header, a body cut off mid-upload.
/**
 * @param {Server} srv
 * @param {{ method?: string, path?: string, headers?: Record<string, string> }} [options]
 * @returns {Promise<number | undefined>}
 */
const rawStatus = (srv, { method = 'GET', path = '/agent/agents', headers = {} } = {}) => new Promise((ok, bad) => {
  const r = request({ host: '127.0.0.1', port: portOf(srv), method, path, headers }, res => {
    res.resume();
    res.on('end', () => ok(res.statusCode));
  });
  r.on('error', bad);
  r.end();
});

describe('robustness', () => {
  test('loopback mode refuses a request with no Host header at all', async () => {
    const reply = await new Promise(done => {
      const s = connect(portOf(open), '127.0.0.1', () => s.end('GET /agent/agents HTTP/1.0\r\n\r\n'));
      let text = '';
      s.on('data', chunk => { text += chunk; });
      s.on('end', () => done(text));
    });
    assert.match(String(reply), /^HTTP\/1\.1 403 /);
  });

  test('loopback mode refuses a foreign Host header (DNS rebinding)', async () => {
    const port = portOf(open);
    assert.equal(await rawStatus(open, { headers: { Host: `evil.example:${port}` } }), 403);
    assert.equal(await rawStatus(open, { headers: { Host: `localhost:${port}` } }), 200);
    assert.equal(await rawStatus(open, { headers: { Host: `LOCALHOST:${port}` } }), 200,
      'host names are case-insensitive (RFC 9110), as in native/CoachHTTP.swift');
    assert.equal(await rawStatus(open, { headers: { Host: 'localhost:1' } }), 403, 'the port must match too');
  });

  test('a character split across two body chunks arrives whole', async () => {
    const body = Buffer.from(JSON.stringify({ agent: 'é', moves: [] }));
    const split = body.indexOf(0xa9);
    const headers = { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked', ...LOCAL };
    const reply = await new Promise((ok, bad) => {
      const r = request({ host: '127.0.0.1', port: portOf(open), method: 'POST', path: '/agent/move', headers },
        res => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { text += chunk; });
          res.on('end', () => ok([res.statusCode, JSON.parse(text)]));
        });
      r.on('error', bad);
      r.write(body.subarray(0, split));
      r.end(body.subarray(split));
    });
    assert.deepEqual(reply, [503, { error: 'é is not available on this computer' }]);
  });

  test('a client that hangs up mid-upload does not take the bridge down', async () => {
    await new Promise(done => {
      const s = connect(portOf(open), '127.0.0.1', () => {
        s.write('POST /agent/move HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: http://localhost\r\n' +
          'Content-Type: application/json\r\nContent-Length: 500\r\n\r\n{"agent":',
          () => { s.destroy(); done(undefined); });
      });
    });
    assert.equal((await fetch(url(open, '/agent/agents'))).status, 200);
  });

  test('a failure that is not an Error object is still answered, with its text', async () => {
    const isExec = () => {
      // eslint-disable-next-line no-throw-literal -- the case under test: a dependency that throws a non-Error
      throw 'disk gone';
    };
    const odd = await bridge({ ...machine, isExec });
    const r = await post(odd, { agent: 'codex', moves: [] });
    assert.deepEqual([r.status, await r.json()], [500, { error: 'disk gone' }]);
  });

  test('an unexpected failure during a move is answered with a 500 and reported in one log line', async () => {
    const lines = /** @type {string[]} */ ([]);
    const host = { ...machine, isExec: () => { throw new Error('disk on fire'); } };
    const broken = await listen(createBridge({ host, root, log: line => lines.push(line) }));
    const r = await post(broken, { agent: 'codex', moves: [] });
    assert.deepEqual([r.status, await r.json()], [500, { error: 'disk on fire' }]);
    assert.deepEqual(lines, ['[bridge] disk on fire']);
  });

  test('a terminal log that fails while the caller hangs up neither crashes the bridge nor leaves it busy',
    async () => {
    const held = heldRun();
    const log = () => { throw new Error('stdout closed'); };
    const srv = await listen(createBridge({ host: { ...machine, run: held.run }, root, log }));
    const ac = new AbortController();
    const hangUp = fetch(url(srv, '/agent/move'), {
      method: 'POST', signal: ac.signal, headers: { 'Content-Type': 'application/json', ...LOCAL },
      body: JSON.stringify({ agent: 'codex', moves: [] }),
    }).catch(() => null);
    await held.started;
    ac.abort();
    await Promise.all([hangUp, held.aborted]);
    assert.equal((await post(srv, { agent: 'codex', moves: ['e2e4'] })).status, 200);
  });

  for (const [what, thrown, logged] of /** @type {const} */ ([
    ['an Error, with its stack', new Error('disk on fire'), /^\[bridge\] internal error: Error: disk on fire\n {4}at /],
    ['anything else, as Node shows it', 'disk gone', /^\[bridge\] internal error: 'disk gone'$/],
  ])) {
    test(`an unexpected failure is answered with a 500 and reported in one log line: ${what}`, async () => {
      const lines = /** @type {string[]} */ ([]);
      const host = { ...machine, isExec: () => { throw thrown; } };
      const broken = await listen(createBridge({ host, root, log: line => lines.push(line) }));
      const r = await fetch(url(broken, '/agent/agents'));
      assert.equal(r.status, 500);
      assert.deepEqual(await r.json(), { error: 'internal error' });
      assert.equal(lines.length, 1);
      assert.match(lines[0] ?? '', logged);
    });
  }

  test('a bridge built without a log still answers an unexpected failure', async () => {
    const broken = await bridge({ ...machine, isExec: () => { throw new Error('disk on fire'); } });
    assert.equal((await fetch(url(broken, '/agent/agents'))).status, 500);
  });

  test('an unexpected failure is still answered when the log itself fails', async () => {
    const host = { ...machine, isExec: () => { throw new Error('disk on fire'); } };
    const broken = await listen(createBridge({ host, root, log: () => { throw new Error('stdout closed'); } }));
    assert.equal((await fetch(url(broken, '/agent/agents'))).status, 500);
    assert.equal((await fetch(url(broken, '/agent/agents'))).status, 500, 'the bridge is still up');
  });
});

describe('agent runs', () => {
  test('a hung-up move cancels the agent run, so the next move is not refused as busy', async () => {
    const held = heldRun();
    const srv = await bridge({ ...machine, run: held.run });
    const ac = new AbortController();
    const hangUp = fetch(url(srv, '/agent/move'), {
      method: 'POST', signal: ac.signal, headers: { 'Content-Type': 'application/json', ...LOCAL },
      body: JSON.stringify({ agent: 'codex', moves: [] }),
    }).catch(() => null);
    await held.started;
    ac.abort();
    await Promise.all([hangUp, held.aborted]);
    assert.equal((await post(srv, { agent: 'codex', moves: ['e2e4'] })).status, 200);
  });

  test('one agent run at a time: an overlapping move is refused with 429', async () => {
    const held = heldRun();
    const srv = await bridge({ ...machine, run: held.run });
    const first = post(srv, { agent: 'codex', moves: ['e2e4'] });
    await held.started;
    assert.equal((await post(srv, { agent: 'codex', moves: ['e2e4'] })).status, 429);
    held.release();
    assert.equal((await first).status, 200);
  });
});

describe('paired (LAN) callers', () => {
  /** @param {Partial<Machine>} host */
  const failureFor = async host => {
    const lines = /** @type {string[]} */ ([]);
    const lan = await listen(createBridge({ host, root, token: 't', log: line => lines.push(line) }));
    const r = await post(lan, { agent: 'codex', moves: [] }, { 'X-Gnomus-Token': 't' });
    return { status: r.status, error: (await r.json()).error, lines };
  };

  test('get a fixed failure reason instead of raw agent output, which goes to the terminal', async () => {
    const leaky = { ...machine, run: async () => 'Error at C:\\Users\\someone\\secret.txt' };
    const { status, error, lines } = await failureFor(leaky);
    assert.equal(status, 502);
    assert.equal(error, "codex could not play a move (details in the bridge's terminal)");
    assert.match(lines.join('\n'), /someone/);
  });

  test('leave the whole agent output in the terminal, past the snippet and without its escape sequences', async () => {
    const tail = 'the reason sits past the snippet';
    const long = { ...machine, run: async () => `\x1b[31m${'x'.repeat(200)} ${tail}` };
    const { lines } = await failureFor(long);
    assert.equal(lines.find(line => line.includes(tail)), `[bridge] codex output: ${'x'.repeat(200)} ${tail}`);
  });

  test('get the fixed reason for an unexpected failure during a move, whose text goes to the terminal', async () => {
    const host = { ...machine, isExec: () => { throw new Error('disk on fire'); } };
    const { status, error, lines } = await failureFor(host);
    assert.equal(status, 500);
    assert.equal(error, "codex could not play a move (details in the bridge's terminal)");
    assert.deepEqual(lines, ['[bridge] disk on fire']);
  });

  test('never see a local path from a refused batch file or an unreadable npm shim', async () => {
    const win = { ...machine, platform: 'win32', isExec: (/** @type {string} */ p) => p === join(BIN, 'codex.cmd') };
    const refused = await failureFor({ ...win, readText: () => 'echo hi' });
    assert.equal(refused.status, 503);
    const unreadable = await failureFor({
      ...win, readText: () => { throw new Error(`ENOENT: no such file, open '${join(BIN, 'codex.cmd')}'`); },
    });
    assert.equal(unreadable.status, 503);
    for (const { error, lines } of [refused, unreadable]) {
      assert.doesNotMatch(error, /bin|cmd/);
      assert.match(lines.join('\n'), /codex\.cmd/);
    }
  });
});

describe('command line', () => {
  /** @type {Array<[string[], number]>} */
  const ports = [
    [[], 5198], [['--port', '8080'], 8080], [['--lan', '--port', '0'], 0], [['8080'], 5198],
    [['--port', '65535'], 65535],
  ];
  for (const [args, port] of ports) {
    test(`parsePort(${JSON.stringify(args)}) is ${port}`, () => assert.equal(parsePort(args), port));
  }
  for (const args of [['--port'], ['--port', 'x'], ['--port', '65536'], ['--port', '-1'], ['--port', '1.5'],
    ['--port', '--lan']]) {
    test(`parsePort(${JSON.stringify(args)}) is a usage error`, () => {
      assert.throws(() => parsePort(args), /--port needs a number/);
    });
  }

  test('lanAddresses keeps only private, external IPv4 addresses', () => {
    /** @param {string} address @returns {import('node:os').NetworkInterfaceInfo} */
    const nic = (address, family = 'IPv4', internal = false) =>
      /** @type {import('node:os').NetworkInterfaceInfo} */ ({ address, family, internal, netmask: '', mac: '',
        cidr: null, scopeid: 0 });
    const found = lanAddresses({
      wifi: [nic('192.168.1.20'), nic('fe80::1', 'IPv6')],
      lo: [nic('127.0.0.1', 'IPv4', true), nic('10.0.0.9', 'IPv4', true)],
      vpn: [nic('100.64.0.2')],
      eth: [nic('10.0.0.5'), nic('172.16.0.9'), nic('172.32.0.1'), nic('203.0.113.4')], gone: undefined,
    });
    assert.deepEqual(found, ['192.168.1.20', '10.0.0.5', '172.16.0.9']);
  });

  test('loopback mode serves on 127.0.0.1 only and lists the agents', async () => {
    const printed = /** @type {string[]} */ ([]);
    const started = await startBridge(['--port', '0'], { root, host: machine, print: line => printed.push(line) });
    servers.push(.../** @type {Server[]} */ (started));
    assert.equal(started.length, 1);
    const [loopback] = started;
    assert.ok(loopback);
    const port = /** @type {import('node:net').AddressInfo} */ (loopback.address()).port;
    assert.equal(printed[0], `Gnomus agent bridge on http://127.0.0.1:${port}`);
    assert.deepEqual(printed.slice(1), ['  claude      missing', '  codex       ready', '  gemini      missing']);
    assert.equal((await fetch(`http://127.0.0.1:${port}/agent/agents`)).status, 200);
  });

  test('LAN mode also listens on each private address and prints a pairing link with a fresh token for it',
    async () => {
    const bound = /** @type {string[]} */ ([]), printed = /** @type {string[]} */ ([]);
    /** @type {any} */
    const listenFake = async (
      /** @type {Server} */ _server, /** @type {number} */ port, /** @type {string} */ address,
    ) => {
      bound.push(`${address}:${port}`);
      return { address: () => ({ port: 5198 }) };
    };
    const nic = { address: '192.168.1.20', family: 'IPv4', internal: false, netmask: '', mac: '', cidr: null };
    const host = { ...machine, env: { ...machine.env, CLAUDECODE: '1' } };
    await startBridge(['--lan'], { root, host, interfaces: () => ({ wifi: [/** @type {any} */ (nic)] }),
      listen: listenFake, print: line => printed.push(line) });
    assert.deepEqual(bound, ['127.0.0.1:5198', '192.168.1.20:5198']);
    assert.ok(printed.includes('  claude      missing (active)'), printed.join('\n'));
    const link = printed.find(line => line.includes('?bridge='));
    assert.match(link ?? '',
      /^ {2}http:\/\/192\.168\.1\.20:5198\/\?bridge=http:\/\/192\.168\.1\.20:5198&token=[\w-]{12}$/);
    assert.match(printed.at(-1) ?? '', /plain HTTP/);
  });

  test('LAN mode with no private address is refused before anything listens', async () => {
    const bound = /** @type {string[]} */ ([]);
    /** @type {any} */
    const listenFake = async (
      /** @type {Server} */ _server, /** @type {number} */ port, /** @type {string} */ address,
    ) => {
      bound.push(`${address}:${port}`);
      return { address: () => ({ port: 5198 }) };
    };

    const started = startBridge(['--lan'], { root, host: machine, interfaces: () => ({}), listen: listenFake,
      print: () => {} });

    await assert.rejects(started, { message: '--lan found no private network address' });
    assert.deepEqual(bound, []);
  });

  test('run as a program, a bad --port is a usage error with exit code 2', () => {
    const script = fileURLToPath(new URL('../server/bridge.js', import.meta.url));
    try {
      execFileSync(process.execPath, [script, '--port', 'x'], { stdio: 'pipe' });
      assert.fail('the bridge started');
    } catch (e) {
      const { status, stderr } = /** @type {{ status: number, stderr: Buffer }} */ (e);
      assert.equal(status, 2);
      assert.match(String(stderr), /^gnomus bridge: --port needs a number/);
    }
  });
});
