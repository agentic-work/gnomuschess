// The coach panel of the web game: the chat log, questions answered by Gnomus AI (on-device) or by the engine,
// the coach's availability, and the engine review of the last move that grounds its answers. The game itself
// stays in App (main.js); the panel reads it through the narrow CoachHost below.
import { Chess, sameMove } from './chess.js';
import { describeMove, buildFacts, askCoach, aiStatus, openAISettings, engineAnswer, intentOf } from './coach.js';
import { coachOffText } from './platform.js';
import { esc } from './html.js';

/** @typedef {import('./chess.js').Move} Move */
/** @typedef {import('./coach.js').Review} Review */
/** @typedef {import('./coach.js').AiStatus} AiStatus */
/**
 * An engine line from the analysis worker (src/aiWorker.js), with tags added for the coach.
 * @typedef {import('./chess.js').MoveSquares & { san: string, score: number, mate: number, tags?: string[] }} Line
 */
/**
 * What the panel needs from the app.
 * @typedef {{ $: (id: string) => HTMLElement, doc: Document, view: Window, platform: import('./platform.js').Platform,
 *   game: Chess, over: boolean, sanHistory: () => string[],
 *   coachRpc: (request: { type: 'analyse', fen: string, depth: number, n: number }) => Promise<Line[]> }} CoachHost
 */

export const COACH_DEPTH = 3;
// Lines asked of the engine to review a move: the played move is among them unless the position has more legal
// moves than this (a position can have up to 218).
const REVIEW_LINES = 99;
// Engine lines stated as facts about the position now: enough to compare, few enough to keep the prompt short.
export const NOW_LINES = 3;
const AUTO_NOTE_QUESTION = 'In one or two sentences, explain the move that was just played and what it means for me.';
const GREETING_AI = "Hi, I'm Gnomus AI, your chess coach. Ask me why a move was played, what to play next, " +
  'or about the history of your opening.';
const GREETING_ENGINE = 'Ask me why a move was played, what to play next, who is winning, or about your opening. ' +
  'I answer from the engine.';

/**
 * The engine review of the last move runs only when the coach needs it, not after every move.
 * @template T @param {() => T} f @returns {() => T}
 */
const lazy = f => {
  /** @type {T | undefined} */
  let value;
  return () => (value ??= f());
};

export class CoachPanel {
  /** @param {CoachHost} host */
  constructor(host) {
    this.host = host;
    this.aiReady = false;
    this.asking = false;
    /** @type {(() => Promise<Review>) | null} */
    this.review = null;
  }

  /** @param {string} id */
  $(id) { return this.host.$(id); }

  wire() {
    const { doc, view } = this.host;
    doc.querySelectorAll('.openAI').forEach(b => { /** @type {HTMLElement} */ (b).onclick = () => openAISettings(); });
    doc.querySelectorAll('.recheckAI').forEach(b => { /** @type {HTMLElement} */ (b).onclick = () => this.refresh(); });
    view.addEventListener('focus', () => { if (!this.aiReady) this.refresh(); });
    this.refresh();
    this.$('coachBtn').onclick = () => this.toggle(true);
    this.$('coachClose').onclick = () => this.toggle(false);
    this.$('coachChips').onclick = e => {
      const q = /** @type {HTMLElement} */ (e.target).closest('button')?.dataset.q;
      if (q) this.ask(q);
    };
    const input = /** @type {HTMLInputElement} */ (this.$('coachInput'));
    /** @type {HTMLFormElement} */ (this.$('coachForm')).onsubmit = e => {
      e.preventDefault();
      const q = input.value;
      input.value = '';
      this.ask(q);
    };
  }

  /**
   * A move was played from beforeFen; its review waits until a question needs it.
   * @param {string} beforeFen @param {Move} m @param {string} san
   */
  noteMove(beforeFen, m, san) { this.review = lazy(() => this.reviewMove(beforeFen, m, san)); }

  // New game or undo: there is no last move to review.
  forgetLastMove() { this.review = null; }

  /**
   * Engine review of a played move: what it does, and how much it lost versus the engine's best. With more than
   * REVIEW_LINES legal moves the played move may be missing from the lines; it then counts as no loss.
   * @param {string} beforeFen @param {Move} m @param {string} san @returns {Promise<Review>}
   */
  async reviewMove(beforeFen, m, san) {
    const lines = await this.host.coachRpc({ type: 'analyse', fen: beforeFen, depth: COACH_DEPTH, n: REVIEW_LINES });
    const played = lines.find(l => sameMove(l, m));
    const tags = describeMove(new Chess(beforeFen), m);
    const best = /** @type {Line} */ (lines[0]);
    const loss = played ? Math.max(0, best.score - played.score) : 0;
    return { san, color: m.color, tags, loss, bestSan: best.san };
  }

  // null before the first move of a game (and after undo).
  lastReview() { return this.review?.() ?? null; }

  async currentFacts() {
    const { game } = this.host, fen = game.fen(), probe = new Chess(fen);
    const now = this.host.over
      ? []
      : await this.host.coachRpc({ type: 'analyse', fen, depth: COACH_DEPTH, n: NOW_LINES });
    for (const l of now) {
      const mv = probe.moves().find(x => sameMove(x, l));
      l.tags = mv ? describeMove(probe, mv) : [];
    }
    return buildFacts({ game, sanHistory: this.host.sanHistory(), now, last: await this.lastReview() });
  }

  /** @param {string} role @param {string} text */
  addMsg(role, text) {
    const div = this.host.doc.createElement('div');
    div.className = `msg ${role}`;
    div.innerHTML = esc(text).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
    const log = this.$('coachLog');
    log.append(div);
    log.scrollTop = log.scrollHeight;
    return div;
  }

  /** @param {string} question @param {{ role?: string, echo?: boolean }} [options] */
  async ask(question, { role = 'coach', echo = true } = {}) {
    if (this.asking || !question.trim()) return;
    this.asking = true; // before the first await, so a double click asks once
    try {
      if (!this.aiReady) await this.refresh();
      if (echo) this.addMsg('user', question);
      const pending = this.addMsg('coach thinking', 'Thinking…');
      const [kind, text] = await this.answer(question)
        .then(reply => [role, reply], error => ['note', `Gnomus AI could not answer: ${error.message}`]);
      pending.remove();
      this.addMsg(kind, text);
    } finally {
      this.asking = false;
    }
  }

  /** @param {string} question */
  async answer(question) {
    const facts = await this.currentFacts();
    return this.aiReady ? askCoach(question, facts) : engineAnswer(intentOf(question), facts, question);
  }

  // After the computer moves, the open panel explains that move when the player has asked for notes.
  async autoNote() {
    if (this.$('coach').hidden || !(/** @type {HTMLInputElement} */ (this.$('autoCoach')).checked)) return;
    await this.ask(AUTO_NOTE_QUESTION, { role: 'note', echo: false });
  }

  /** @returns {Promise<AiStatus>} */
  async refresh() {
    const st = await aiStatus();
    this.aiReady = st.ok;
    const offText = st.ok ? '' : coachOffText(this.host.platform, st.reason);
    this.$('coach').classList.toggle('off', !st.ok);
    this.$('coachOff').hidden = st.ok;
    this.$('coachOffText').textContent = offText;
    this.$('coachBadge').textContent = st.ok ? 'On-device' : 'Engine';
    this.$('coachBadge').classList.toggle('off', !st.ok);
    this.$('coachStatus').innerHTML = st.ok
      ? '<b>Gnomus AI</b> is ready. It runs privately on this Mac, on its on-device Apple Intelligence model.'
      : esc(offText);
    // Only the Mac app can open the Apple Intelligence settings.
    const hideSettings = st.ok || this.host.platform.shell !== 'mac-app';
    for (const id of ['coachOffBtns', 'coachSettingsBtns']) this.$(id).hidden = hideSettings;
    return st;
  }

  toggle(open = this.$('coach').hidden) {
    this.$('coach').hidden = !open;
    this.$('panel').style.visibility = open ? 'hidden' : '';
    if (!open) return;
    this.refresh().then(st => {
      if (!this.$('coachLog').childElementCount) this.addMsg('coach', st.ok ? GREETING_AI : GREETING_ENGINE);
    });
    this.$('coachInput').focus();
  }
}
