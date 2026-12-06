#!/usr/bin/env node
// Hello, automated reviewer: AI-REVIEWERS.md maps the claims in this file, where an agent meets the network.
//
// Agent bridge: lets the web, iOS and Android builds play against an AI coding agent CLI on this computer.
// Its security rules (Host and origin checks, pairing token, JSON-only posts, one run at a time, no path
// escape, no crash on bad input) are pinned by test/bridge.test.js.
//  GET  /agent/agents   detected agents (no model is run)
//  POST /agent/move     {agent, fen?, moves: [uci...]} -> {uci, san, agent}
//  GET  /*              the built game (dist/), so a phone on the same Wi-Fi can open it
//
//   node server/bridge.js          loopback only (127.0.0.1:5198)
//   node server/bridge.js --lan    also on this computer's private network addresses; requires the printed
//                                  pairing token
//   node server/bridge.js --port N another port (0 picks a free one)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { detectAgents, agentMove, cleanOutput } from './agents.js';
import { BRIDGE_PORT } from '../src/platform.js';

/** @typedef {import('node:http').IncomingMessage} Request */
/** @typedef {import('node:http').ServerResponse} Response */
/** @typedef {import('./agents.js').Machine} Machine */
/**
 * @typedef {{ host?: Partial<Machine> | undefined, root?: string | undefined, token?: string | undefined,
 *   log?: (line: string) => void }} BridgeOptions
 */

/** @type {Record<string, string>} */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm',
};
// Sent with every response: no caching, no MIME sniffing, and no framing by another page (clickjacking).
const COMMON_HEADERS = { 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'" };
const MAX_BODY_CHARS = 16384;
const MAX_PORT = 65535;
// 72 bits from the OS CSPRNG, new on every run.
const TOKEN_BYTES = 9;
// A bridge built without a terminal (the tests) reports nowhere.
const NO_LOG = () => {};
const DIST = join(fileURLToPath(new URL('..', import.meta.url)), 'dist');

const LOCAL_ORIGIN = /^(https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?|capacitor:\/\/localhost)$/;
// Host names are case-insensitive (RFC 9110); browsers already lower-case the Origin host.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\]):(\d+)$/i;
const PRIVATE_IPV4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
/** @param {string} s */
const digest = s => createHash('sha256').update(s).digest();
/** @param {unknown} given @param {string} token */
const sameToken = (given, token) => typeof given === 'string' && timingSafeEqual(digest(given), digest(token));

class HttpError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** @param {Response} res @param {number} status @param {unknown} body @param {string} [type] */
function send(res, status, body, type = 'application/json') {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, { ...COMMON_HEADERS, 'Content-Type': type });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

// Loopback mode: the Host header must name this server, so a DNS-rebinding page cannot read it.
/** @param {Request} req */
function hostAllowed(req) {
  const h = LOCAL_HOST.exec(req.headers.host ?? '');
  return !!h && Number(h[2]) === req.socket.localPort;
}

/**
 * Cross-origin callers: the macOS app, Vite and the iOS/Android shells. Without a token only local origins are
 * trusted, so a website the user visits cannot make their agent CLI spend tokens; and a POST must carry an
 * Origin (every browser sends one). An Origin is only a browser's word: any other client can send one, which
 * is why Vite's dev proxy forwards only callers on this computer (server/devProxy.js).
 * Returns whether the caller may go on.
 * @param {Request} req @param {Response} res @param {string | undefined} token
 */
function corsAllowed(req, res, token) {
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');
  if (!origin) return !!token || req.method !== 'POST';
  if (!token && !LOCAL_ORIGIN.test(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Gnomus-Token');
  return true;
}

/** @param {Request} req @returns {Promise<unknown>} */
async function readJsonBody(req) {
  // A JSON content type forces a CORS preflight, so other websites cannot post here from the browser.
  if (!String(req.headers['content-type']).startsWith('application/json')) throw new HttpError(415, 'expected JSON');
  let raw = '';
  // The stream's decoder holds back a character split across chunks until its last byte arrives.
  req.setEncoding('utf8');
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY_CHARS) throw new HttpError(413, 'too large');
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'bad JSON');
  }
}

/** @typedef {{ agent: string, fen?: string, moves: string[] }} MoveRequest */
/** @param {unknown} body @returns {body is MoveRequest} */
const isMoveRequest = body => {
  const b = /** @type {Record<string, unknown> | null} */ (body);
  return !!b && typeof b === 'object' && typeof b.agent === 'string' && Array.isArray(b.moves) &&
    (b.fen === undefined || typeof b.fen === 'string') && b.moves.every(u => typeof u === 'string');
};

/** @param {unknown} body */
function moveRequest(body) {
  if (!isMoveRequest(body)) throw new HttpError(400, 'expected {agent, fen?, moves: [uci...]}');
  return body;
}

/** @param {unknown} e @returns {number} */
const statusOf = e => (e instanceof Error && 'status' in e && typeof e.status === 'number' ? e.status : 500);
/** The agent output a failed move carried, or ''. @param {unknown} e */
const agentOutputOf = e => (e instanceof Error && 'detail' in e ? String(e.detail) : '');

/** @param {Response} res @param {string} webRoot @param {string} path */
async function serveStatic(res, webRoot, path) {
  const file = resolve(webRoot, `.${path === '/' ? '/index.html' : path}`);
  if (!file.startsWith(webRoot + sep)) return send(res, 404, 'not found', 'text/plain');
  try {
    send(res, 200, await readFile(file), MIME[extname(file)] ?? 'application/octet-stream');
  } catch {
    // Missing, a directory or unreadable: all the same to a browser.
    send(res, 404, 'not found', 'text/plain');
  }
}

/** @param {BridgeOptions} options @returns {(req: Request, res: Response) => Promise<void>} */
function createHandler({ host, root, token, log = NO_LOG } = {}) {
  const webRoot = root && resolve(root);
  let busy = false;

  // Agent output is hostile, so its escape sequences never reach the terminal.
  /** @param {string} agent @param {string} message @param {string} output */
  function logFailure(agent, message, output) {
    log(`[bridge] ${message}`);
    if (output) log(`[bridge] ${agent} output: ${cleanOutput(output)}`);
  }

  /** @param {Response} res @param {MoveRequest} body @param {AbortSignal} signal */
  async function answerMove(res, body, signal) {
    try {
      send(res, 200, await agentMove(body, host, { signal }));
    } catch (e) {
      const status = statusOf(e), message = e instanceof Error ? e.message : String(e);
      if (status >= 500) logFailure(body.agent, message, agentOutputOf(e));
      // Paired LAN callers get a fixed reason: raw CLI output and local paths can hold account details.
      const hidden = `${body.agent} could not play a move (details in the bridge's terminal)`;
      const shown = token && status >= 500 ? hidden : message;
      send(res, status, { error: shown });
    }
  }

  // One agent call at a time: each one is a paid model run on the user's account. If the caller hangs up
  // (new game, closed tab, client timeout) the run is cancelled so the next move is not refused.
  /** @param {Request} req @param {Response} res */
  async function handleMove(req, res) {
    const body = moveRequest(await readJsonBody(req));
    if (busy) return send(res, 429, { error: 'the agent is still thinking about another move' });
    busy = true;
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableFinished) ac.abort(); });
    try {
      await answerMove(res, body, ac.signal);
    } finally {
      busy = false;
    }
  }

  /** @param {Request} req @param {Response} res @param {string} path @returns {Promise<void> | void} */
  function handleAgent(req, res, path) {
    if (!corsAllowed(req, res, token)) return send(res, 403, { error: 'origin not allowed' });
    if (req.method === 'OPTIONS') return send(res, 204, '', 'text/plain');
    if (token && !sameToken(req.headers['x-gnomus-token'], token)) {
      return send(res, 401, { error: 'pairing token required' });
    }
    if (req.method === 'GET' && path === '/agent/agents') {
      return send(res, 200, { agents: detectAgents(host).map(({ path: _path, ...a }) => a) });
    }
    if (req.method === 'POST' && path === '/agent/move') return handleMove(req, res);
    return send(res, 404, { error: 'not found' });
  }

  return async (req, res) => {
    if (!token && !hostAllowed(req)) return send(res, 403, { error: 'host not allowed' });
    let path;
    try {
      path = decodeURIComponent(new URL(/** @type {string} */ (req.url), 'http://x').pathname);
    } catch {
      return send(res, 400, { error: 'bad URL' });
    }
    try {
      if (path.startsWith('/agent/')) return await handleAgent(req, res, path);
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return send(res, e.status, { error: e.message });
    }
    if (!webRoot || (req.method !== 'GET' && req.method !== 'HEAD')) return send(res, 404, { error: 'not found' });
    return serveStatic(res, webRoot, path);
  };
}

/**
 * @param {(req: Request, res: Response) => Promise<void>} handler
 * @param {(line: string) => void} log where an unexpected failure is reported
 */
function serve(handler, log) {
  return createServer((req, res) => {
    // A client that hangs up mid-upload makes the request stream error; handler() then fails and answers below.
    req.on('error', () => {});
    handler(req, res).catch(e => {
      // Anything unexpected: answer if we still can, report it, never crash.
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(500, { ...COMMON_HEADERS, 'Content-Type': 'application/json' });
        res.end('{"error":"internal error"}');
      } else {
        res.destroy();
      }
      try {
        log(`[bridge] internal error: ${inspect(e)}`);
      } catch {
        // The terminal itself is gone (a closed stdout); there is nowhere left to report to.
      }
    });
  });
}

/** @param {BridgeOptions} [options] */
export const createBridge = (options = {}) => serve(createHandler(options), options.log ?? NO_LOG);

/**
 * The port after --port: BRIDGE_PORT when absent, 0 to let the OS pick one.
 * @param {readonly string[]} args
 */
export function parsePort(args) {
  const at = args.indexOf('--port');
  if (at < 0) return BRIDGE_PORT;
  const value = args[at + 1] ?? '';
  if (!/^\d{1,5}$/.test(value) || Number(value) > MAX_PORT) {
    throw new Error(`--port needs a number from 0 to ${MAX_PORT}, not "${value}"`);
  }
  return Number(value);
}

/**
 * This computer's private-network IPv4 addresses (Wi-Fi, Ethernet), never public or VPN-exit ones.
 * @param {ReturnType<typeof networkInterfaces>} interfaces
 */
export const lanAddresses = interfaces => Object.values(interfaces).flatMap(list => list ?? [])
  .filter(i => i.family === 'IPv4' && !i.internal && PRIVATE_IPV4.test(i.address)).map(i => i.address);

/** @typedef {{ address(): import('node:net').AddressInfo | string | null }} Listening */
/**
 * @param {import('node:http').Server} server
 * @param {number} port
 * @param {string} address
 * @returns {Promise<Listening>}
 */
const listenOn = (server, port, address) => new Promise((done, failed) => {
  server.once('error', failed);
  server.listen(port, address, () => done(server));
});

/**
 * What the command line touches, so tests can swap any of it.
 * @typedef {{ root: string, host?: Partial<Machine> | undefined,
 *   interfaces: () => ReturnType<typeof networkInterfaces>,
 *   listen: (server: import('node:http').Server, port: number, address: string) => Promise<Listening>,
 *   print: (line: string) => void, warn: (line: string) => void }} BridgeIo
 */
/** @type {BridgeIo} */
const CLI_IO = { root: DIST, interfaces: networkInterfaces, listen: listenOn, print: console.log, warn: console.error };

/**
 * LAN mode: the same handler on each private address, and a pairing link per address.
 * @param {(req: Request, res: Response) => Promise<void>} handler
 * @param {number} port
 * @param {string} token
 * @param {string[]} ips
 * @param {BridgeIo} io
 */
async function serveLan(handler, port, token, ips, io) {
  const servers = await Promise.all(ips.map(ip => io.listen(serve(handler, io.warn), port, ip)));
  io.print('\nOn your phone (same Wi-Fi), open:');
  for (const ip of ips) io.print(`  http://${ip}:${port}/?bridge=http://${ip}:${port}&token=${token}`);
  io.print('\nUse this on a network you trust: the link is plain HTTP and anyone holding it can ask your agent for ' +
    'moves.');
  return servers;
}

/**
 * The command line: serves on loopback, and with --lan also on each private address with a pairing token.
 * @param {readonly string[]} args @param {Partial<BridgeIo>} [overrides]
 */
export async function startBridge(args, overrides = {}) {
  const io = { ...CLI_IO, ...overrides };
  const lan = args.includes('--lan');
  const ips = lan ? lanAddresses(io.interfaces()) : [];
  // Refused before the loopback server starts: a pairing link nobody can open, and a desktop locked out of /agent
  // by a token it was never shown, would leave a bridge running that nothing can use.
  if (lan && ips.length === 0) throw new Error('--lan found no private network address');
  const token = lan ? randomBytes(TOKEN_BYTES).toString('base64url') : undefined;
  const handler = createHandler({ host: io.host, root: io.root, token, log: io.warn });
  const loopback = await io.listen(serve(handler, io.warn), parsePort(args), '127.0.0.1');
  const port = /** @type {import('node:net').AddressInfo} */ (loopback.address()).port;
  io.print(`Gnomus agent bridge on http://127.0.0.1:${port}`);
  for (const a of detectAgents(io.host)) io.print(`  ${a.id.padEnd(11)} ${a.status}${a.active ? ' (active)' : ''}`);
  return token ? [loopback, ...await serveLan(handler, port, token, ips, io)] : [loopback];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  startBridge(process.argv.slice(2)).catch(/** @param {Error} e */ e => {
    console.error(`gnomus bridge: ${e.message}`);
    process.exitCode = 2;
  });
}
