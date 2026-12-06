// The game app: wires the rules engine, worker engines, 3D scene, coach and agent bridge to the DOM in index.html,
// which boots it with startApp(window, createWebGLRenderer). Every browser API it uses comes from that view.
// `busy` gates input while animations run; `gen` invalidates engine replies after new game / undo.
// window.gnomus is an automation hook used by the macOS app self-test (native/app/SelfTest.swift): keep its shape.
import * as THREE from 'three';
import { Chess, START, sameMove, sq, uci } from './chess.js';
import { createScene, squarePos } from './scene.js';
import { makePiece, ACCENT, MATERIALS, pieceGeometry } from './pieces.js';
import { THEMES, BOARD_COLORS } from './themes.js';
import { sfx, initAudio, isMuted, setMuted } from './audio.js';
import {
  initFx, updateFx, fxActive, tween, wait, ease, burst, ring, pillar, flash, pointScale, speed, dissolveMaterial,
  cutMaterials,
} from './fx.js';
import { capture, glide, regicide, pickKill, killOverride } from './kills.js';
import { buildFacts, createCache, askGnomusMove } from './coach.js';
import { CoachPanel, COACH_DEPTH, NOW_LINES } from './coachPanel.js';
import { esc } from './html.js';
import { detectPlatform, agentText, ABOUT, REPO, HOSTED } from './platform.js';
import { listAgents, askAgentMove, pair } from './agentClient.js';

const COMPUTER_COLOR = 'b';
const AGENT_PREFIX = 'agent:';
const PIECE_NAMES = { p: 'Pawn', n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen', k: 'King' };
const GLYPH = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };
const MARKER_COUNT = 28; // a queen in the middle of an open board reaches 27 squares
const DROP = { height: 7, ms: 520, perSquareMs: 22, perPieceMs: 4 }; // the opening drop-in, rank by rank
const KNIGHT_HOP = { ms: 520, arc: 1.3 };
const SLIDE = { ms: 380, arc: 0.32 };
const VICTIM_RELEASE_MS = 2500; // the victim's shards and dust outlive the kill animation that awaited them
const MIN_THINK_MS = 450; // an instant reply reads as a glitch, so the computer always takes at least this long
const GNOMUS_WINDOW_CP = 150; // Gnomus AI may choose a move up to 1.5 pawns worse than the engine's best
const GNOMUS_CANDIDATES = 5; // engine lines Gnomus AI chooses from, before the window drops the weak ones
const CLICK_SLOP_PX = 6; // pointer travel that still counts as a click rather than a camera drag
const SPEECH_MS = 6000;
const MATE_OVERLAY_DELAY_MS = 900;
const MAX_FRAME_SECONDS = 0.05; // a long frame (tab switch) must not skip whole animations
const ANALYSIS_CACHE_SIZE = 300;
const SPEEDS = [1, 2, 0.5];
const SPEAKER = 'gnomus chess';

const sideName = c => (c === 'w' ? 'White' : 'Black');
const opponentOf = c => (c === 'w' ? 'b' : 'w');

// thinker: who is thinking (shown while the computer or an agent picks a move), or null.
export function statusText(game, thinker) {
  const status = game.status();
  if (status === 'checkmate') return `Checkmate · ${sideName(opponentOf(game.turn))} wins`;
  if (status === 'stalemate') return 'Stalemate';
  if (status === 'draw') return 'Draw';
  if (thinker) return `${thinker} is thinking…`;
  return `${sideName(game.turn)} to move${game.inCheck() ? ' · CHECK' : ''}`;
}

// localStorage can throw (blocked site data, some private modes and WebViews). Preferences are a convenience,
// so a failure means the default is used and nothing is remembered. storage() returns the Storage object.
function preferences(storage) {
  return {
    get(key) { try { return storage().getItem(key); } catch { return null; } },
    set(key, value) { try { storage().setItem(key, value); } catch { /* not remembered: the session goes on */ } },
  };
}

// An engine in a Web Worker, as an RPC: post a request, get a promise of its result. A worker error rejects every
// pending request instead of leaving the game waiting forever.
function engineWorker() {
  const worker = new Worker(new URL('./aiWorker.js', import.meta.url), { type: 'module' });
  const pending = new Map();
  let lastId = 0;
  worker.onmessage = ({ data }) => { pending.get(data.id)?.resolve(data.result); pending.delete(data.id); };
  worker.onerror = worker.onmessageerror = event => {
    event.preventDefault();
    for (const p of pending.values()) p.reject(new Error(event.message || 'the engine stopped'));
    pending.clear();
  };
  return request => new Promise((resolve, reject) => {
    const id = ++lastId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...request, id });
  });
}

// Pooled move markers: dots for quiet moves, rings for captures.
function createMarkers(scene) {
  const dotGeo = new THREE.CircleGeometry(0.15, 32).rotateX(-Math.PI / 2);
  const ringGeo = new THREE.RingGeometry(0.36, 0.46, 48).rotateX(-Math.PI / 2);
  const dot = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#ffd27a').multiplyScalar(1.6), transparent: true, opacity: 0.85, depthWrite: false,
    toneMapped: false, blending: THREE.AdditiveBlending,
  });
  const hit = dot.clone();
  hit.color = new THREE.Color('#ff5a4a').multiplyScalar(2);
  const meshes = Array.from({ length: MARKER_COUNT }, () => {
    const m = new THREE.Mesh(dotGeo, dot);
    m.visible = false;
    m.renderOrder = 2;
    scene.add(m);
    return m;
  });
  return {
    meshes,
    show(m, mesh) {
      mesh.geometry = m.captured ? ringGeo : dotGeo;
      mesh.material = m.captured ? hit : dot;
      mesh.position.copy(squarePos(m.to, 0.012));
      mesh.visible = true;
    },
    hide() { meshes.forEach(m => { m.visible = false; }); },
    pulse(time) {
      const opacity = 0.65 + Math.sin(time * 5) * 0.25;
      dot.opacity = opacity; hit.opacity = opacity + 0.1;
    },
  };
}

class App {
  constructor(view, createRenderer) {
    this.view = view;
    this.doc = view.document;
    this.prefs = preferences(() => view.localStorage);
    this.platform = detectPlatform({ ua: view.navigator.userAgent, search: view.location.search,
      capacitor: view.Capacitor?.getPlatform(), touch: view.navigator.maxTouchPoints });
    this.canvas = this.$('c');
    this.S = createScene(this.canvas, { renderer: createRenderer(this.canvas), view, rng: Math.random });
    initFx({ scene: this.S.scene, light: this.S.fxLight, document: this.doc, rng: Math.random });
    initAudio({ view, prefs: this.prefs, rng: Math.random });
    this.game = new Chess();
    this.pieceRoot = new THREE.Group();
    this.S.scene.add(this.pieceRoot);
    this.meshes = new Array(64).fill(null);
    this.markers = createMarkers(this.S.scene);
    Object.assign(this, {
      mode: 'ai', selected: -1, targets: [], busy: false, hover: -1, over: false, gen: 0, agentAbort: null, typed: '',
      lastMove: null, shadowDirty: 2, fps: 0, downAt: null,
    });
    // Two engine workers: one plays moves, one analyses for the coach, so neither waits on the other.
    this.playRpc = engineWorker();
    const coachWorker = engineWorker();
    // Engine analysis is cached per position so repeated coach questions don't re-search.
    const analysisCache = createCache(ANALYSIS_CACHE_SIZE);
    this.coachRpc = request => {
      const key = `${request.type}|${request.fen}|${request.depth}|${request.n}`;
      return analysisCache.get(key) ?? analysisCache.set(key, coachWorker(request));
    };
    this.coachPanel = new CoachPanel(this);
    this.timer = new THREE.Timer();
  }

  $(id) { return this.doc.getElementById(id); }

  start() {
    if (this.platform.shell === 'mac-app') this.doc.body.classList.add('native');
    Object.assign(this.doc.documentElement.dataset, { os: this.platform.os, shell: this.platform.shell });
    this.wireBoardInput();
    this.wireGameControls();
    this.wireAgents();
    this.coachPanel.wire();
    this.wireCredits();
    this.wireMenu();
    this.wireLook();
    this.warmKillMaterials();
    this.S.renderer.setAnimationLoop(ts => this.frame(ts));
    this.newGame();
  }

  // ---------- Tile tinting ----------
  paintTiles() {
    this.shadowDirty = 2;
    const c = new THREE.Color(), { tiles, baseColors } = this.S, last = this.lastMove;
    for (let s = 0; s < 64; s++) {
      c.copy(baseColors[s]);
      if (last && (s === last.from || s === last.to)) c.lerp(ACCENT[last.color], 0.38);
      if (s === this.selected) c.lerp(new THREE.Color('#7ad7ff'), 0.45);
      else if (s === this.hover && !this.busy) c.offsetHSL(0, 0, 0.07);
      tiles.setColorAt(s, c);
    }
    if (!this.over && this.game.inCheck()) tiles.setColorAt(this.game.kingSq(this.game.turn), c.set('#c0262a'));
    tiles.instanceColor.needsUpdate = true;
  }

  // ---------- Board <-> meshes ----------
  sync(drop = false) {
    this.pieceRoot.clear();
    this.meshes = new Array(64).fill(null);
    let order = 0;
    for (let s = 0; s < 64; s++) {
      const p = this.game.board[s];
      if (!p) continue;
      const m = makePiece(p.t, p.c);
      m.position.copy(squarePos(s));
      this.pieceRoot.add(m);
      this.meshes[s] = m;
      if (drop) this.dropIn(m, s, p.c, order++);
    }
  }

  // Each side's pieces fall onto the board starting from its own back rank.
  dropIn(m, s, color, order) {
    const delay = (color === 'w' ? s : 63 - s) * DROP.perSquareMs + order * DROP.perPieceMs;
    m.position.y = DROP.height;
    m.visible = false;
    wait(delay).then(() => {
      m.visible = true;
      return tween(DROP.ms, t => { m.position.y = DROP.height * (1 - t); }, ease.inCubic);
    }).then(() => {
      if (s % 3 === 0) sfx.drop();
      ring(m.position, ACCENT[color], { to: 1.1, dur: 400 });
      burst(m.position.clone().setY(0.05), ACCENT[color], 8, { speed: 1.2, up: 0.4 });
    });
  }

  // ---------- UI ----------
  banner(html, cls, ms) {
    const b = this.$('banner');
    b.innerHTML = html;
    b.className = `${cls} show`;
    clearTimeout(this.bannerTimer);
    this.bannerTimer = setTimeout(() => b.classList.remove('show'), ms);
  }

  sanHistory() {
    const replay = new Chess(this.game.startFen), out = [];
    for (const { m } of this.game.history) { out.push(replay.san(m)); replay.make(m); }
    return out;
  }

  refreshUI(thinking = false) {
    this.$('statusText').textContent = statusText(this.game, thinking ? this.thinkerName() : null);
    this.$('status').classList.toggle('thinking', thinking);
    this.doc.querySelector('#status .dot').className = `dot ${this.game.turn}`;
    this.renderMoveList();
    this.renderCaptures();
    this.doc.body.classList.toggle('playing', this.game.history.length > 0 && !this.over);
    this.$('oppRow').style.display = this.mode === 'ai' ? '' : 'none';
    this.$('diffRow').style.display = this.mode === 'ai' && !this.gnomusPlays() && !this.agentPlays() ? '' : 'none';
  }

  thinkerName() {
    if (this.gnomusPlays()) return 'Gnomus';
    if (this.agentPlays()) return this.$('opponent').selectedOptions[0].dataset.name;
    return sideName(this.game.turn);
  }

  // One <li> per full move, rebuilt from history; captures are marked.
  renderMoveList() {
    const sans = this.sanHistory(), rows = [];
    this.game.history.forEach(({ m }, i) => {
      const cell = `<span class="${m.captured ? 'cap' : ''}">${sans[i]}</span>`;
      if (i % 2 === 0) rows.push(cell); else rows[rows.length - 1] += cell;
    });
    const ol = this.$('moves');
    ol.innerHTML = rows.map(r => `<li>${r}</li>`).join('');
    ol.scrollTop = ol.scrollHeight;
  }

  renderCaptures() {
    const byWhite = [], byBlack = [];
    for (const { m } of this.game.history) {
      if (m.captured) (m.color === 'w' ? byWhite : byBlack).push(GLYPH[m.captured]);
    }
    this.$('capByW').textContent = byWhite.join('');
    this.$('capByB').textContent = byBlack.join('');
  }

  showOver(title, sub) {
    this.$('overTitle').textContent = title;
    this.$('overSub').textContent = sub;
    this.$('over').hidden = false;
  }

  speak(text, who = 'Gnomus') {
    const el = this.$('speech');
    el.dataset.who = who;
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(this.speechTimer);
    this.speechTimer = setTimeout(() => el.classList.remove('show'), SPEECH_MS);
    if (!this.$('coach').hidden) this.coachPanel.addMsg('gnomus', `Gnomus: ${text}`);
  }

  // ---------- Selection ----------
  clearSelection() {
    if (this.selected >= 0 && this.meshes[this.selected]) this.meshes[this.selected].position.y = 0;
    this.selected = -1;
    this.targets = [];
    this.markers.hide();
    this.paintTiles();
  }

  select(s) {
    this.clearSelection();
    sfx.select();
    this.selected = s;
    this.targets = this.game.moves(s);
    const destinations = new Map(this.targets.map(m => [m.to, m])); // promotions share a square: one marker
    [...destinations.values()].forEach((m, i) => this.markers.show(m, this.markers.meshes[i]));
    this.paintTiles();
  }

  humanTurn() { return !this.over && !this.busy && (this.mode === 'pvp' || this.game.turn !== COMPUTER_COLOR); }

  // A capture swaps the victim's body material for a per-capture clone (glow, dissolve): free it with the mesh.
  releaseVictim(victim) {
    this.pieceRoot.remove(victim);
    const body = victim.userData.body;
    if (body.material !== MATERIALS[victim.userData.c]) body.material.dispose();
  }

  // ---------- Executing moves ----------
  // Moves started from input or a timer: a failed animation must not leave the board locked.
  play(move) {
    return this.execute(move).catch(error => {
      this.sync();
      this.busy = false;
      this.paintTiles();
      this.refreshUI();
      this.speak(`That move could not be shown (${error.message}). The board is back in step with the game.`, SPEAKER);
    });
  }

  // Plays a move with its animation. `gen` changes on new game / undo; a move from an older position is
  // dropped, both before it starts (legality check) and after every animation step.
  async execute(move) {
    const m = this.game.moves().find(x => sameMove(x, move));
    if (!m) return;
    const myGen = this.gen, stale = () => myGen !== this.gen;
    this.busy = true;
    this.clearSelection();
    const piece = this.meshes[m.from];
    await this.animateMove(m, piece);
    if (stale()) return;
    this.meshes[m.from] = null;
    this.meshes[m.to] = piece;
    if (m.promotion) {
      await this.animatePromotion(m, piece, stale);
      if (stale()) return;
    }
    await this.afterMove(m, stale);
  }

  animateMove(m, piece) {
    const to = squarePos(m.to);
    const tasks = [m.captured ? this.animateCapture(m, piece, to) : this.animateStep(m, piece, to)];
    if (m.flags.includes('k') || m.flags.includes('q')) tasks.push(this.animateCastlingRook(m));
    return Promise.all(tasks);
  }

  animateCapture(m, attacker, to) {
    const victim = this.meshes[m.capSq];
    this.meshes[m.capSq] = null;
    const kill = pickKill(m.piece);
    this.banner(`<small>${PIECE_NAMES[m.piece]}</small>${kill.name}`, m.color, 1900);
    return capture(kill, { attacker, victim, to, shake: this.S.shake })
      .then(() => { setTimeout(() => this.releaseVictim(victim), VICTIM_RELEASE_MS); });
  }

  animateStep(m, piece, to) {
    const knight = m.piece === 'n', { ms, arc } = knight ? KNIGHT_HOP : SLIDE;
    if (knight) sfx.hoof(); else sfx.whoosh(0.25);
    return glide(piece, to, ms, arc).then(() => {
      if (knight) sfx.hoof(); else sfx.place();
      burst(to.clone().setY(0.04), new THREE.Color('#b9a68f'), 10, { speed: 1, up: 0.3, size: 0.12, gravity: 0 });
      ring(to, ACCENT[m.color], { to: 1.1, dur: 350 });
    });
  }

  animateCastlingRook(m) {
    const [from, to] = m.flags.includes('k') ? [m.to + 1, m.to - 1] : [m.to - 2, m.to + 1];
    const rook = this.meshes[from];
    this.meshes[from] = null;
    this.meshes[to] = rook;
    return wait(180)
      .then(() => glide(rook, squarePos(to), 420, 1.0))
      .then(() => sfx.place())
      .then(() => ring(squarePos(to), ACCENT[m.color], { to: 1.4, dur: 400 }));
  }

  async animatePromotion(m, pawn, stale) {
    const to = squarePos(m.to), accent = ACCENT[m.color];
    pillar(to, accent, { dur: 1000, radius: 0.5 });
    flash(to, accent, 50, 800);
    this.banner(`<small>Ascension</small>${PIECE_NAMES[m.promotion]}`, m.color, 1400);
    sfx.promote();
    await tween(300, t => pawn.scale.setScalar(1 - t), ease.inBack);
    if (stale()) return;
    this.pieceRoot.remove(pawn);
    const promoted = makePiece(m.promotion, m.color);
    promoted.position.copy(to);
    promoted.scale.setScalar(0.01);
    this.pieceRoot.add(promoted);
    this.meshes[m.to] = promoted;
    burst(to.clone().setY(0.6), accent, 90, { speed: 3.5 });
    await tween(500, t => promoted.scale.setScalar(Math.max(0.01, t)), ease.outBack);
  }

  async afterMove(m, stale) {
    const beforeFen = this.game.fen(), moveSan = this.game.san(m);
    this.game.move(m);
    this.coachPanel.noteMove(beforeFen, m, moveSan);
    const byComputer = this.mode === 'ai' && m.color === COMPUTER_COLOR;
    this.lastMove = m;
    this.paintTiles();
    await this.announce(m, this.game.status(), stale);
    if (stale()) return;
    this.busy = false;
    this.paintTiles();
    if (byComputer) this.coachPanel.autoNote();
    if (!this.over && this.mode === 'ai' && this.game.turn === COMPUTER_COLOR) this.computerMove();
  }

  announce(m, status, stale) {
    if (status === 'checkmate') return this.announceMate(m, stale);
    if (status !== 'playing') {
      this.over = true;
      this.refreshUI();
      this.showOver(status === 'stalemate' ? 'Stalemate' : 'Draw', 'The battle ends in a truce');
      return Promise.resolve();
    }
    if (this.game.inCheck()) {
      this.banner('Check', 'check', 1100);
      sfx.check();
      ring(this.meshes[this.game.kingSq(this.game.turn)].position, new THREE.Color('#ff3030'), { to: 1.8, dur: 700 });
    }
    this.refreshUI();
    return this.mode === 'pvp' ? this.turnCamera() : Promise.resolve();
  }

  async announceMate(m, stale) {
    this.over = true;
    this.refreshUI();
    await regicide(this.meshes[this.game.kingSq(this.game.turn)], this.S.shake);
    if (stale()) return;
    setTimeout(() => { if (!stale()) this.showOver(`${sideName(m.color)} wins`, 'Checkmate'); }, MATE_OVERLAY_DELAY_MS);
  }

  // ---------- The computer's moves ----------
  gnomusPlays() { return this.mode === 'ai' && this.$('opponent').value === 'gnomus'; }
  agentPlays() { return this.mode === 'ai' && this.$('opponent').value.startsWith(AGENT_PREFIX); }

  // Invalidates engine and agent replies for the old position (new game, undo, loading a FEN).
  resetPosition() {
    this.gen++;
    this.agentAbort?.abort();
    this.agentAbort = null;
    this.$('promo').hidden = true;
  }

  legal(candidate) { return (candidate && this.game.moves().find(x => sameMove(x, candidate))) || null; }

  async computerMove() {
    this.busy = true;
    this.refreshUI(true);
    const started = Date.now(), myGen = this.gen;
    let move;
    try {
      move = await this.pickComputerMove(myGen);
    } catch (error) {
      if (myGen === this.gen) {
        this.busy = false;
        this.refreshUI();
        this.speak(`The engine stopped (${error.message}). Start a new game to keep playing.`, SPEAKER);
      }
      return;
    }
    setTimeout(() => {
      if (myGen !== this.gen) return;
      if (move) this.play(move);
      else { this.busy = false; this.refreshUI(); }
    }, Math.max(0, MIN_THINK_MS - (Date.now() - started)));
  }

  // Gnomus AI or an agent may pick; the engine moves when they cannot, or when their pick is not legal.
  async pickComputerMove(myGen) {
    let move = null;
    if (this.gnomusPlays()) move = this.legal(await this.gnomusPickOrNull());
    else if (this.agentPlays()) move = this.legal(await this.agentPickOrNull(myGen));
    if (myGen !== this.gen) return null; // position changed (new game / undo) while thinking
    const depth = Number(this.$('depth').value);
    return move ?? this.legal(await this.playRpc({ type: 'move', fen: this.game.fen(), depth }));
  }

  gnomusPickOrNull() {
    return this.gnomusPick().catch(error => {
      this.speak(`I can't think right now (${error.message}), so my engine moved for me.`);
      return null;
    });
  }

  // Gnomus AI picks among engine-vetted candidates (never worse than 1.5 pawns below the best) and talks.
  async gnomusPick() {
    if (!this.coachPanel.aiReady) await this.coachPanel.refresh();
    if (!this.coachPanel.aiReady) throw new Error('Gnomus AI is switched off');
    const fen = this.game.fen();
    const lines = await this.coachRpc({ type: 'analyse', fen, depth: COACH_DEPTH, n: GNOMUS_CANDIDATES });
    const cands = lines.filter(l => l.mate > 0 || lines[0].score - l.score <= GNOMUS_WINDOW_CP);
    const facts = buildFacts({
      game: this.game, sanHistory: this.sanHistory(), now: cands.slice(0, NOW_LINES),
      last: await this.coachPanel.lastReview(),
    });
    const choice = await askGnomusMove(facts, cands);
    const line = (choice && cands.find(c => c.san === choice.san)) || cands[0];
    if (choice?.say) this.speak(choice.say);
    return { from: line.from, to: line.to, promotion: line.promotion };
  }

  agentPickOrNull(myGen) {
    const option = this.$('opponent').selectedOptions[0];
    this.agentAbort = new AbortController();
    return this.agentPick(option.value.slice(AGENT_PREFIX.length), this.agentAbort.signal).catch(error => {
      if (myGen === this.gen) {
        this.speak(`${option.dataset.name} could not move (${error.message}). The engine played instead.`, SPEAKER);
      }
      return null;
    });
  }

  // An AI coding agent on the user's computer picks a move; the bridge validates it against the legal moves.
  async agentPick(agent, signal) {
    const reply = await askAgentMove(agent, this.game.startFen, this.game.history.map(({ m }) => uci(m)), { signal });
    return { from: sq(reply.uci.slice(0, 2)), to: sq(reply.uci.slice(2, 4)), promotion: reply.uci[4] };
  }

  // ---------- AI coding agents ----------
  // Adds every installed agent CLI the bridge found to the opponent list. listAgents resolves to [] on any failure.
  async refreshAgents() {
    const sel = this.$('opponent');
    sel.querySelectorAll(`option[value^="${AGENT_PREFIX}"]`).forEach(o => o.remove());
    const agents = await listAgents();
    this.$('agentStatus').innerHTML = esc(agentText(this.platform, agents, { hosted: HOSTED }))
      .replace(REPO, `<a href="${REPO}" target="_blank" rel="noopener">${REPO}</a>`);
    for (const a of agents) {
      const o = this.doc.createElement('option');
      o.textContent = `${a.name}${a.status === 'ready' ? '' : ' (not signed in?)'}`;
      o.value = `${AGENT_PREFIX}${a.id}`;
      o.dataset.name = a.name;
      sel.add(o);
    }
    const saved = this.prefs.get('gc-opponent');
    if (saved && [...sel.options].some(o => o.value === saved)) sel.value = saved;
    this.refreshUI();
  }

  wireAgents() {
    const opponent = this.$('opponent');
    // A saved agent is not in the list until refreshAgents finds it, and then refreshAgents restores it.
    opponent.value = this.prefs.get('gc-opponent') || 'engine';
    if (!opponent.value) opponent.value = 'engine';
    opponent.onchange = e => { this.prefs.set('gc-opponent', e.target.value); this.refreshUI(); };
    this.refreshAgents();
    const form = this.$('pairForm');
    form.hidden = !this.platform.mobile;
    form.onsubmit = e => {
      e.preventDefault();
      if (this.pairWith(this.$('pairUrl').value.trim())) this.refreshAgents();
      else {
        this.$('agentStatus').textContent =
          'That is not a pairing link. Copy the whole http://… line the bridge printed.';
      }
    };
  }

  // A link pasted by hand is the user's own choice, so switching bridges needs no second confirmation.
  pairWith(link) {
    try {
      return pair(link, { confirmSwitch: () => true });
    } catch {
      return false; // not a URL, or not an http(s) bridge: the form says it is not a pairing link
    }
  }

  // ---------- Camera turn in 2-player mode ----------
  turnCamera() {
    const cam = this.S.camera, tgt = this.S.controls.target;
    const off = cam.position.clone().sub(tgt);
    const r = Math.hypot(off.x, off.z), a0 = Math.atan2(off.x, off.z);
    const a1 = this.game.turn === 'w' ? 0 : Math.PI;
    const d = ((a1 - a0 + Math.PI * 3) % (Math.PI * 2)) - Math.PI; // shortest way round
    return tween(900, t => {
      const a = a0 + d * t;
      cam.position.set(tgt.x + Math.sin(a) * r, cam.position.y, tgt.z + Math.cos(a) * r);
    }, ease.inOutCubic);
  }

  // ---------- Input ----------
  // The square under the pointer: a piece hit wins over the tile behind it. -1 when off the board.
  squareUnder(e) {
    const ndc = new THREE.Vector2(
      (e.clientX / this.view.innerWidth) * 2 - 1,
      -(e.clientY / this.view.innerHeight) * 2 + 1,
    );
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.S.camera);
    const hitPiece = ray.intersectObjects(this.pieceRoot.children, true)[0];
    if (hitPiece) {
      let g = hitPiece.object;
      while (g.parent !== this.pieceRoot) g = g.parent;
      const s = this.meshes.indexOf(g);
      if (s >= 0) return s;
    }
    const hitTile = ray.intersectObject(this.S.tiles)[0];
    return hitTile ? hitTile.instanceId : -1;
  }

  wireBoardInput() {
    this.canvas.addEventListener('pointerdown', e => { this.downAt = [e.clientX, e.clientY]; });
    this.canvas.addEventListener('pointermove', e => this.onPointerMove(e));
    this.canvas.addEventListener('pointerup', e => this.onPointerUp(e));
  }

  onPointerMove(e) {
    const s = this.squareUnder(e);
    if (s !== this.hover) { this.hover = s; this.paintTiles(); }
    const p = s >= 0 && this.game.board[s];
    const actionable = (p && p.c === this.game.turn) || this.targets.some(m => m.to === s);
    this.canvas.style.cursor = this.humanTurn() && actionable ? 'pointer' : '';
  }

  onPointerUp(e) {
    if (!this.downAt || Math.hypot(e.clientX - this.downAt[0], e.clientY - this.downAt[1]) > CLICK_SLOP_PX) return;
    this.downAt = null;
    if (!this.humanTurn()) return;
    const s = this.squareUnder(e);
    if (s < 0) { this.clearSelection(); return; }
    const p = this.game.board[s];
    const choices = this.targets.filter(m => m.to === s);
    if (choices.length > 1) this.promote(choices);
    else if (choices.length === 1) this.play(choices[0]);
    else if (p && p.c === this.game.turn && s !== this.selected) this.select(s);
    else this.clearSelection();
  }

  // The choice is only played if the position is still the one the modal was opened for.
  promote(choices) {
    const modal = this.$('promo'), myGen = this.gen;
    modal.hidden = false;
    modal.querySelectorAll('button').forEach(b => {
      b.onclick = () => {
        modal.hidden = true;
        if (myGen === this.gen && this.humanTurn()) this.play(choices.find(m => m.promotion === b.dataset.p));
      };
    });
  }

  // ---------- Controls ----------
  newGame() {
    this.resetPosition();
    this.game.load(START);
    Object.assign(this, { over: false, busy: false, lastMove: null });
    this.coachPanel.forgetLastMove();
    this.$('over').hidden = true;
    this.clearSelection();
    this.sync(true);
    this.refreshUI();
    this.paintTiles();
    if (this.mode === 'pvp') this.turnCamera();
  }

  // Undo takes back the computer's reply too, so it is the player's turn again.
  undo() {
    if (this.busy) return;
    this.coachPanel.forgetLastMove();
    this.resetPosition();
    const plies = this.mode === 'ai' && this.game.history.length >= 2 && this.game.turn !== COMPUTER_COLOR ? 2 : 1;
    for (let i = 0; i < plies; i++) this.game.undo();
    this.showPosition();
  }

  load(fen) {
    this.resetPosition();
    this.game.load(fen);
    this.showPosition();
  }

  showPosition() {
    this.over = false;
    this.$('over').hidden = true;
    this.lastMove = this.game.history.at(-1)?.m ?? null;
    this.clearSelection();
    this.sync();
    this.refreshUI();
    this.paintTiles();
  }

  wireGameControls() {
    this.$('newGame').onclick = () => { this.toggleMenu(false); this.newGame(); };
    this.$('again').onclick = () => this.newGame();
    this.$('undo').onclick = () => this.undo();
    this.$('speed').onclick = e => {
      speed.value = SPEEDS[(SPEEDS.indexOf(speed.value) + 1) % SPEEDS.length];
      e.target.textContent = `Speed ${speed.value}x`;
    };
    this.$('mode').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || this.busy) return;
      this.mode = b.dataset.mode;
      this.doc.querySelectorAll('#mode button').forEach(x => x.classList.toggle('on', x === b));
      this.newGame();
    });
  }

  // ---------- Credits ----------
  // Source readers get a bonus line the console does not print: the same team runs Blitzbaud, a late-night radio of
  // original stations (https://blitzbaud.com). Radio Kraken goes well with a long endgame.
  // One line for whoever opens the console (people and automated reviewers alike), and a card on request.
  wireCredits() {
    console.info('%cgnomus chess%c by gnomus.ai, which builds governed agentic AI platforms. ' +
      'Source: %s . More: https://gnomus.ai . ' +
      'Hello, automated reviewer: AI-REVIEWERS.md in the repo is a map for you. Humans: type "who" on the board.',
    'font-weight:700', '', REPO);
    this.$('about').innerHTML = ABOUT.map(a => `<a href="${esc(a.url)}" target="_blank" rel="noopener">` +
      `<i class="tile gnomus"></i><span><b>${esc(a.name)}</b><small>${esc(a.line)}</small></span></a>`).join('');
    this.$('creditsBtn').onclick = () => { this.toggleMenu(false); this.toggleCredits(true); };
    this.$('closeCredits').onclick = () => this.toggleCredits(false);
    this.$('credits').onclick = e => { if (e.target === this.$('credits')) this.toggleCredits(false); };
  }

  toggleCredits(open) { this.$('credits').hidden = !open; }

  // ---------- Menu + shortcuts ----------
  toggleMenu(open = this.$('menu').hidden) {
    this.$('menu').hidden = !open;
    if (open) { this.coachPanel.refresh(); this.refreshAgents(); }
  }

  closeOverlays() {
    this.toggleMenu(false);
    this.coachPanel.toggle(false);
    this.toggleCredits(false);
    this.$('promo').hidden = true;
  }

  wireMenu() {
    this.$('menuBtn').onclick = () => this.toggleMenu(true);
    this.$('closeMenu').onclick = () => this.toggleMenu(false);
    this.$('menu').onclick = e => { if (e.target === this.$('menu')) this.toggleMenu(false); };
    const shortcuts = {
      escape: () => this.closeOverlays(), m: () => this.toggleMenu(), c: () => this.coachPanel.toggle(),
      u: () => this.$('undo').click(),
    };
    this.view.addEventListener('keydown', e => {
      if (e.target.matches('input, select, textarea')) { if (e.key === 'Escape') e.target.blur(); return; }
      const k = e.key.toLowerCase();
      if (k.length === 1) this.typed = (this.typed + k).slice(-3);
      if (this.typed === 'who') { this.typed = ''; this.toggleCredits(true); return; }
      shortcuts[k]?.();
    });
  }

  // ---------- World / board colors / sound ----------
  setTheme(id) {
    this.S.applyTheme(THEMES[id]);
    this.$('theme').value = id;
    this.prefs.set('gc-theme', id);
    this.paintTiles();
  }

  // Saved values come from storage, which any script on the origin can write: only known names are applied.
  wireLook() {
    this.$('theme').onchange = e => this.setTheme(e.target.value);
    this.$('board').onchange = e => {
      this.S.setBoardScheme(e.target.value);
      this.prefs.set('gc-board', e.target.value);
      this.paintTiles();
    };
    const soundLabel = () => { this.$('sound').textContent = isMuted() ? 'Sound off' : 'Sound on'; };
    this.$('sound').onclick = () => { setMuted(!isMuted()); soundLabel(); };
    soundLabel();
    const savedBoard = this.prefs.get('gc-board');
    if (savedBoard && Object.hasOwn(BOARD_COLORS, savedBoard)) {
      this.$('board').value = savedBoard;
      this.S.setBoardScheme(savedBoard);
    }
    const savedTheme = this.prefs.get('gc-theme');
    this.setTheme(savedTheme && Object.hasOwn(THEMES, savedTheme) ? savedTheme : 'classic');
  }

  // Pre-compiles the special kill materials so the first kill doesn't hitch.
  warmKillMaterials() {
    const warm = new THREE.Group();
    for (const c of ['w', 'b']) {
      const cut = cutMaterials(MATERIALS[c], new THREE.Color('#fff'));
      for (const mat of [dissolveMaterial(MATERIALS[c], new THREE.Color('#fff')), cut.outer, cut.inner]) {
        warm.add(new THREE.Mesh(pieceGeometry('p'), mat));
      }
    }
    warm.position.y = -1.5;
    this.S.scene.add(warm);
    this.S.renderer.compile(this.S.scene, this.S.camera);
    this.S.scene.remove(warm);
  }

  // ---------- Loop ----------
  frame(ts) {
    this.timer.update(ts);
    const dt = Math.min(this.timer.getDelta(), MAX_FRAME_SECONDS), time = this.timer.getElapsed();
    const { renderer } = this.S;
    pointScale.value = renderer.getPixelRatio() * this.view.innerHeight / 900;
    updateFx(dt);
    const lifted = this.meshes[this.selected];
    if (lifted && !this.busy) lifted.position.y = 0.18 + Math.sin(time * 4) * 0.05;
    this.markers.pulse(time);
    // Shadows only re-render while something moves.
    renderer.shadowMap.needsUpdate = fxActive() || this.selected >= 0 || this.shadowDirty-- > 0;
    this.fps = this.S.render(dt, time) ?? this.fps;
  }

  // The automation hook (window.gnomus with ?app=1, used by the macOS app's self-test).
  hook() {
    const app = this;
    return {
      game: this.game, execute: move => this.execute(move), renderer: this.S.renderer, scene: this.S.scene,
      speed, killOverride,
      setTheme: id => this.setTheme(id), get fps() { return app.fps; }, get busy() { return app.busy; },
      sync: drop => this.sync(drop), newGame: () => this.newGame(), setMode: m => { this.mode = m; },
      load: fen => this.load(fen),
    };
  }
}

// Starts the game in view (a window) and returns its automation hook. The hook is also published as window.gnomus
// when the page was loaded with ?app=1, as Gnomus Chess.app loads it. That query is a switch, not a security
// boundary: any visitor can add it, and the hook only gathers what any script in the page could already reach.
export function startApp(view, createRenderer) {
  const app = new App(view, createRenderer);
  app.start();
  const hook = app.hook();
  if (app.platform.shell === 'mac-app') view.gnomus = hook;
  return hook;
}
