// Gnomus AI chess coach: grounded engine facts + an on-device language model (served at /coach/*).
// Every move and evaluation the user sees comes from the engine; model output is only accepted when it
// names an engine-listed move, and the engine answers on its own when the model is unavailable.
import { sqName } from './chess.js';
import { openingFor } from './openings.js';
import { HOSTED } from './platform.js';

/** @typedef {import('./chess.js').Chess} Chess */
/** @typedef {import('./chess.js').Move} Move */
/** @typedef {import('./chess.js').Color} Color */
/** @typedef {import('./chess.js').PieceType} PieceType */
/** @typedef {import('./openings.js').Opening} Opening */
/** @typedef {'credits' | 'eval' | 'concept' | 'why' | 'history' | 'best' | 'other'} Intent */
/** An engine line for the side to move: centipawns from its view, mate in moves (positive when it mates). */
/** @typedef {{ san: string, score: number, mate: number, tags?: string[] }} EngineLine */
/** @typedef {{ san: string, tags: string[], cpWhite: number, mate: number }} TopLine */
/** The previous move's review; loss is how many centipawns it scored below the engine's best move. */
/** @typedef {{ san: string, color: Color, tags: string[], loss: number, bestSan?: string | undefined }} Review */
/**
 * @typedef {{ fen: string, turn: Color, moveNo: number, sanHistory: string[], opening: Opening | null,
 *   material: Record<Color, number>, status: string, inCheck: boolean, evalWhite: number, mate: number,
 *   top: TopLine[], last: Review | null }} Facts
 */

/** @type {Record<PieceType, string>} */
const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
/** @type {Record<PieceType, number>} */
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
const CENTRE = new Set(['d4', 'e4', 'd5', 'e5']);
// Upper limits, in centipawns, of each move grade (by loss) and each verdict (by evaluation).
const LOSS_CP = { best: 10, good: 50, inaccuracy: 120, mistake: 300 };
const EVAL_CP = { equal: 30, slight: 100, clear: 250 };
/** @param {Color} c */
const side = c => (c === 'w' ? 'White' : 'Black');
/** @param {Color} c @returns {Color} */
const opponent = c => (c === 'w' ? 'b' : 'w');

/** Castling, captures and promotions, read from the move alone. @param {Move} m */
function moveKind(m) {
  const out = [];
  if (m.flags.includes('k')) out.push('castles kingside to safety');
  if (m.flags.includes('q')) out.push('castles queenside to safety');
  if (m.captured) out.push(`captures the ${NAME[m.captured]} on ${sqName(m.capSq)}`);
  if (m.promotion) out.push(`promotes to a ${NAME[m.promotion]}`);
  return out;
}

/** Development and the centre, read from the move alone. @param {Move} m */
function placementTags(m) {
  const out = [];
  const homeRank = m.color === 'w' ? 0 : 7;
  if ((m.piece === 'n' || m.piece === 'b') && (m.from >> 3) === homeRank) out.push(`develops the ${NAME[m.piece]}`);
  if (CENTRE.has(sqName(m.to))) {
    out.push(m.piece === 'p' ? 'stakes a claim in the centre' : `centralises the ${NAME[m.piece]}`);
  }
  return out;
}

/**
 * Pieces (pawns aside) that the piece on `s` attacks, most valuable first. Runs on the position after the
 * move, with the mover's side briefly put back on move so its pseudo-moves can be listed.
 * @param {Chess} c @param {number} s @param {Color} us
 */
function attackTargets(c, s, us) {
  c.turn = us;
  const targets = c.pseudo().flatMap(x =>
    (x.from === s && x.captured && x.captured !== 'p' ? [{ t: x.captured, s: x.to }] : []));
  c.turn = opponent(us);
  return targets.sort((a, b) => VALUE[b.t] - VALUE[a.t]);
}

/** A fork, or else the most valuable piece worth attacking, once `m` is made. @param {Chess} c @param {Move} m */
function threatTags(c, m) {
  const them = opponent(m.color), mover = m.promotion ?? m.piece;
  const hits = attackTargets(c, m.to, m.color);
  const pieces = hits.filter(h => h.t !== 'k');
  const valuable = pieces.filter(h => VALUE[h.t] > VALUE[mover] || !c.attacked(h.s, them));
  const [first, second] = pieces;
  if (first && second && (valuable.length || hits.some(h => h.t === 'k'))) {
    return [`forks the ${NAME[first.t]} on ${sqName(first.s)} and the ${NAME[second.t]} on ${sqName(second.s)}`];
  }
  return valuable.slice(0, 1).map(h => `attacks the ${NAME[h.t]} on ${sqName(h.s)}`);
}

/**
 * Whether the moved piece escaped an attack or now hangs, once `m` is made.
 * @param {Chess} c
 * @param {Move} m
 * @param {boolean} wasAttacked
 */
function safetyTags(c, m, wasAttacked) {
  const out = [], mover = m.promotion ?? m.piece;
  const threatened = c.attacked(m.to, opponent(m.color)), defended = c.attacked(m.to, m.color);
  if (wasAttacked && !threatened) out.push(`moves the ${NAME[m.piece]} out of danger`);
  if (threatened && !defended && mover !== 'k') out.push(`leaves the ${NAME[mover]} undefended on ${sqName(m.to)}`);
  return out;
}

// Plain-language reasons for a move, judged from the position before it is played.
/** @param {Chess} c @param {Move} m */
export function describeMove(c, m) {
  const wasAttacked = m.piece !== 'k' && c.attacked(m.from, opponent(m.color));
  const out = [...moveKind(m), ...placementTags(m)];
  c.make(m);
  if (c.inCheck()) out.push(c.moves().length === 0 ? 'delivers checkmate' : 'gives check');
  out.push(...threatTags(c, m), ...safetyTags(c, m, wasAttacked));
  c.unmake();
  return out;
}

/** @param {number} lossCp */
export function classifyMove(lossCp) {
  if (lossCp <= LOSS_CP.best) return 'the best move';
  if (lossCp < LOSS_CP.good) return 'a good move';
  if (lossCp < LOSS_CP.inaccuracy) return 'an inaccuracy';
  if (lossCp < LOSS_CP.mistake) return 'a mistake';
  return 'a blunder';
}

// Offline explanations of core ideas (used by the engine coach and as grounding for the language model).
/** @type {Array<[RegExp, string]>} */
const CONCEPTS = [
  [/cent(re|er)/,
    'The centre (d4, e4, d5, e5) matters because pieces placed there control the most squares and can switch to ' +
    'either wing quickly. Controlling it with pawns gives your pieces safe, active posts and cramps the opponent.'],
  [/develop/,
    'Development means bringing knights and bishops off the back rank early. Each developing move adds an ' +
    'attacker, prepares castling and connects the rooks. Moving the same piece twice in the opening usually ' +
    'wastes time.'],
  [/castl|king safety|safe king/,
    'Castling tucks the king behind pawns and brings a rook toward the centre in one move. Most strong players ' +
    'castle within the first ten moves; an exposed king in the middlegame invites tactics.'],
  [/\bpin/,
    'A pin is when a piece cannot move without exposing a more valuable piece behind it. If the piece behind is ' +
    'the king, the pin is absolute and the pinned piece legally cannot move.'],
  [/fork/,
    'A fork is one piece attacking two or more targets at once. Knights are famous for it because their jumps are ' +
    'hard to see coming.'],
  [/skewer/,
    'A skewer is a reversed pin: a valuable piece is attacked and must move, exposing a weaker piece behind it to ' +
    'capture.'],
  [/tempo|tempi/,
    'A tempo is one move of time. Gaining tempo means making useful moves while forcing your opponent to react, ' +
    'for example developing a piece with an attack.'],
  [/pawn structure|isolated|doubled|passed pawn/,
    'Pawn structure is the long-term skeleton of the game. Isolated and doubled pawns are weaknesses to target; a ' +
    'passed pawn, with no enemy pawns in front of it, can become a winning endgame asset.'],
  [/endgame|opposition/,
    'In the endgame the king becomes a fighting piece. Opposition, with kings facing each other an odd number of ' +
    'squares apart, often decides king-and-pawn endings.'],
  [/sacrific|gambit/,
    'A sacrifice gives up material for something more valuable: time, open lines or an attack on the king. A ' +
    'gambit is a sacrifice in the opening, usually a pawn for faster development.'],
];
const ASKS_WHO_MADE_IT = /who (made|built|wrote|created|designed) (you|this|it|gnomus)|\bcredits?\b/;
const ASKS_FOR_AN_EXPLANATION = /what is|what's|why is|why are|how do|explain|important|mean/;

/** @param {string} text @returns {Intent} */
export function intentOf(text) {
  const t = text.toLowerCase();
  if (ASKS_WHO_MADE_IT.test(t)) return 'credits';
  if (/winning|losing|who.{0,12}better|ahead|behind|advantage|evaluat|score/.test(t)) return 'eval';
  if (CONCEPTS.some(([re]) => re.test(t)) && ASKS_FOR_AN_EXPLANATION.test(t)) return 'concept';
  if (/\bwhy\b|reason|explain|purpose|point of/.test(t)) return 'why';
  if (/histor|opening|named|origin|famous|story/.test(t)) return 'history';
  if (/best|should i|what now|next|suggest|recommend|hint|plan|idea/.test(t)) return 'best';
  if (/eval|winning|losing|ahead|behind|better|position|score|advantage/.test(t)) return 'eval';
  return 'other';
}

/** @param {number} cp */
const pawns = cp => `${cp >= 0 ? '+' : '−'}${(Math.abs(cp) / 100).toFixed(2)}`;
/** @param {{ mate: number, cpWhite: number }} line */
const scoreText = line => (line.mate ? `mate in ${Math.abs(line.mate)}` : pawns(line.cpWhite));
/** @param {string[]} tags @param {string} separator */
const tagsText = (tags, separator) => (tags.length ? separator + tags.join(', ') : '');

/** @param {number} cpWhite */
function verdict(cpWhite) {
  const a = Math.abs(cpWhite), who = cpWhite > 0 ? 'White' : 'Black';
  if (a < EVAL_CP.equal) return 'roughly equal';
  if (a < EVAL_CP.slight) return `slightly better for ${who}`;
  if (a < EVAL_CP.clear) return `clearly better for ${who}`;
  return `winning for ${who}`;
}

// game: Chess at the current position. now: engine lines for the side to move. last: the previous move's review.
/** @param {{ game: Chess, sanHistory: string[], now?: EngineLine[], last?: Review | null }} input @returns {Facts} */
export function buildFacts({ game, sanHistory, now = [], last = null }) {
  const material = { w: 0, b: 0 };
  for (const p of game.board) if (p && p.t !== 'k') material[p.c] += VALUE[p.t];
  /** @param {number} cp */
  const toWhite = cp => (game.turn === 'w' ? cp : -cp);
  const top = now.map(l => ({ san: l.san, tags: l.tags ?? [], cpWhite: toWhite(l.score), mate: l.mate }));
  return {
    fen: game.fen(), turn: game.turn, moveNo: game.full, sanHistory, opening: openingFor(sanHistory),
    material, status: game.status(), inCheck: game.inCheck(),
    evalWhite: top[0]?.cpWhite ?? 0, mate: top[0]?.mate ?? 0, top, last,
  };
}

/** @param {Facts} f */
function evalText(f) {
  if (!f.mate) return `${pawns(f.evalWhite)} from White's view, ${verdict(f.evalWhite)}`;
  return `${side(f.mate > 0 ? f.turn : opponent(f.turn))} has a forced mate in ${Math.abs(f.mate)}`;
}

// The engine's better move, named only when the played move lost more than a best move may.
/** @param {Review} last */
const preferredAlternative = last =>
  (last.bestSan && last.bestSan !== last.san && last.loss > LOSS_CP.best ? last.bestSan : null);

const HISTORY = [
  'The bishop began life as the elephant ("alfil") in shatranj, the Persian and Arabic ancestor of chess.',
  'The modern, long-range queen appeared in late 15th-century Spain, and players nicknamed the faster game ' +
    '"the chess of the mad queen".',
  'The first official World Championship was played in 1886: Wilhelm Steinitz beat Johannes Zukertort.',
  "IBM's Deep Blue beat world champion Garry Kasparov in a six-game match in 1997.",
  'Pawns gained the optional two-square first move in the late 15th century, and en passant was introduced so ' +
    'they could not slip past enemy pawns.',
];

// Who made the game: answered from this text, never by the model.
export const CREDITS = 'gnomus chess was built by **gnomus.ai** (AgenticWork LLC), which builds governed agentic AI ' +
  'platforms. It is one rules engine in six languages, a 3D game on the web, Mac, iOS and Android, and AI coding ' +
  'agents as opponents behind a bridge that validates every position and move. More at gnomus.ai; to talk about ' +
  'agents in your own systems, contact@gnomus.ai. Now, back to the board: your move.';

/** @param {Facts} f */
function bestText(f) {
  if (!f.top.length) return 'There are no legal moves: the game is over.';
  /** @param {TopLine} l @param {number} i */
  const lineText = (l, i) => `${i + 1}. **${l.san}** (${scoreText(l)})${tagsText(l.tags.slice(0, 2), ' — ')}`;
  return `Engine's top moves for ${side(f.turn)}:\n${f.top.map(lineText).join('\n')}`;
}

/** @param {Facts} f */
function whyText(f) {
  const l = f.last;
  if (!l) return 'No moves have been played yet. Make a move and ask me again!';
  const reason = l.tags.length ? `it ${l.tags.join(', ')}` : 'it quietly improves the position';
  const preferred = preferredAlternative(l);
  const pref = preferred ? ` The engine ${l.loss < LOSS_CP.good ? 'slightly ' : ''}preferred **${preferred}**.` : '';
  return `${side(l.color)} played **${l.san}**: ${reason}. The engine rates it as ${classifyMove(l.loss)}.${pref} ` +
    `Position now: ${evalText(f)}.`;
}

/** @type {Record<Intent, (f: Facts, question: string) => string>} */
const ANSWERS = {
  credits: () => CREDITS,
  why: whyText,
  best: bestText,
  concept: (f, question) => CONCEPTS.find(([re]) => re.test(question.toLowerCase()))?.[1] ?? bestText(f),
  history: f => (f.opening
    ? `**${f.opening.name}**: ${f.opening.note}`
    : HISTORY[f.sanHistory.length % HISTORY.length]),
  eval: f => {
    const check = f.inCheck ? ` ${side(f.turn)} is in check.` : '';
    return `${evalText(f)}. Material: White ${f.material.w}, Black ${f.material.b}.${check}`;
  },
  other: f => `${evalText(f)}.\n${bestText(f)}`,
};

/** @param {Intent} intent @param {Facts} f @param {string} [question] */
export const engineAnswer = (intent, f, question = '') => ANSWERS[intent](f, question);

/** @param {TopLine} l */
const topMoveText = l => `${l.san} (${scoreText(l)}${tagsText(l.tags, '; ')})`;

// Compact facts block handed to the language model; it must not invent moves beyond these.
/** @param {Facts} f */
export function factsText(f) {
  const lines = [
    `Side to move: ${side(f.turn)} (move ${f.moveNo}). Status: ${f.status}${f.inCheck ? ', in check' : ''}.`,
    `Moves so far: ${f.sanHistory.length ? f.sanHistory.join(' ') : '(none)'}.`,
    `Opening: ${f.opening ? `${f.opening.name} — ${f.opening.note}` : 'not in book'}.`,
    `Material: White ${f.material.w}, Black ${f.material.b}. Engine evaluation: ${evalText(f)}.`,
    `Engine top moves for ${side(f.turn)}: ${f.top.map(topMoveText).join(' | ') || 'none'}.`,
  ];
  const l = f.last;
  if (l) {
    const preferred = preferredAlternative(l);
    lines.push(`Last move: ${side(l.color)} played ${l.san}${tagsText(l.tags, ' — ')}; ` +
      `engine verdict: ${classifyMove(l.loss)}${preferred ? `; engine preferred ${preferred}` : ''}.`);
  }
  return lines.join('\n');
}

const INSTRUCTIONS = [
  'You are Gnomus AI, the chess coach built into Gnomus Chess, talking to a player during a live game.',
  "Stay on chess. If the player asks what you are, say you are the Gnomus Chess coach running on this Mac's " +
    'on-device Apple Intelligence model.',
  'Rules:',
  '- Use ONLY the engine facts provided for concrete moves, evaluations and verdicts. ' +
    'Never invent moves, variations or evaluations.',
  "- Quote each move's evaluation exactly as written in the facts.",
  '- Only discuss the opening named in the facts; do not mention or compare other openings.',
  '- Use standard algebraic notation and explain ideas in plain language (centre, development, king safety, tactics).',
  "- Answer the player's question directly in one short paragraph of at most 90 words. " +
    'Do not write dialogue or role labels.',
].join('\n');

// Small LRU cache (Map keeps insertion order; re-inserting on read marks an entry as recent).
/** @template K, V @param {number} limit */
export function createCache(limit) {
  /** @type {Map<K, V>} */
  const m = new Map();
  return {
    /** @param {K} k */
    get(k) {
      if (!m.has(k)) return undefined;
      const v = /** @type {V} */ (m.get(k));
      m.delete(k);
      m.set(k, v);
      return v;
    },
    /** @param {K} k @param {V} v */
    set(k, v) {
      m.delete(k);
      m.set(k, v);
      for (const oldest of m.keys()) {
        if (m.size <= limit) break;
        m.delete(oldest);
      }
      return v;
    },
    /** @param {K} k */
    has: k => m.has(k),
    get size() { return m.size; },
  };
}

// Small on-device models sometimes echo a chat transcript; keep only the first coach turn.
/** @param {string} text */
export function cleanReply(text) {
  let t = text.trim().replace(/^(gnomus( ai)?|coach|assistant)\s*:\s*/i, '');
  const echo = t.search(/\n\s*(player|user|gnomus( ai)?|coach)\s*:/i);
  if (echo >= 0) t = t.slice(0, echo);
  return t.trim();
}

// ---------- Gnomus AI (on-device model, served by the app or the dev bridge at /coach/*) ----------
const OFFLINE = 'Gnomus AI is not running. Open Gnomus Chess.app (or run npm run coach for the browser version).';
const HEALTH_TIMEOUT_MS = 5000;
const ANSWER_CACHE_SIZE = 150;

/** @typedef {{ ok: true } | { ok: false, reason: string }} AiStatus */
/** @param {boolean} [hosted] @returns {Promise<AiStatus>} */
export async function aiStatus(hosted = HOSTED) {
  if (hosted) return { ok: false, reason: OFFLINE };
  try {
    const r = await fetch('/coach/health', { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    if (!r.ok) return { ok: false, reason: OFFLINE };
    const j = await r.json();
    return j.available ? { ok: true } : { ok: false, reason: String(j.reason) };
  } catch {
    // Unreachable, timed out or not JSON: the coach is not running, and the engine answers instead.
    return { ok: false, reason: OFFLINE };
  }
}

// Opening System Settings is a convenience: when it fails, the status text already says what to do.
/** @param {boolean} [hosted] */
export async function openAISettings(hosted = HOSTED) {
  if (!hosted) await fetch('/coach/open-settings', { method: 'POST' }).catch(() => undefined);
}

/** @param {string} instructions @param {string} prompt @returns {Promise<string>} */
async function modelText(instructions, prompt) {
  const r = await fetch('/coach/ask', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instructions, prompt }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  if (typeof j.text !== 'string') throw new Error('the coach sent no answer');
  return j.text;
}

// Answers are cached per position, history and question, so repeats are instant and cost nothing.
/** @type {ReturnType<typeof createCache<string, string>>} */
const answers = createCache(ANSWER_CACHE_SIZE);
/** @param {string} question @param {Facts} facts */
export async function askCoach(question, facts) {
  const intent = intentOf(question);
  if (intent === 'credits') return engineAnswer(intent, facts, question);
  const key = `${facts.fen}|${facts.sanHistory.join(' ')}|${question.trim().toLowerCase()}`;
  const hit = answers.get(key);
  if (hit) return hit;
  const prompt = [
    'ENGINE FACTS', factsText(facts), '',
    'ENGINE SUMMARY FOR THIS QUESTION', engineAnswer(intent, facts, question), '',
    'PLAYER QUESTION', question,
  ].join('\n');
  return answers.set(key, cleanReply(await modelText(INSTRUCTIONS, prompt)));
}

// ---------- Gnomus AI as the opponent ----------
// The model chooses among engine-vetted legal moves (it never invents moves) and talks to the player.
const PLAYER_INSTRUCTIONS = `You are Gnomus AI, a cheeky but good-natured gnome chess grandmaster playing a live game \
against the player.
Stay in character and on chess.
Pick exactly one move from the candidate list you are given; never play a move that is not listed.
Reply in exactly two lines:
MOVE: <the move, copied exactly from the list>
SAY: <one short, playful sentence to your opponent about the move, under 20 words>`;

/** @param {string} s */
const plain = s => s.replace(/[*_`"“”]/g, '').trim();
/** @param {string} s */
const bareCandidate = s => plain(s).replace(/[+#]$/, '');

/** @typedef {{ san: string, score: number }} Candidate */
/** @param {Facts} f @param {Candidate[]} candidates */
export function gnomusMovePrompt(f, candidates) {
  const list = candidates.map(c => `${c.san} (${pawns(f.turn === 'w' ? c.score : -c.score)})`).join(', ');
  return `ENGINE FACTS\n${factsText(f)}\n\nYou are playing ${side(f.turn)}. Candidate moves, best first: ${list}.\n` +
    'Usually choose the first move; sometimes choose another listed move if it fits your style.\n' +
    'Reply with MOVE: and SAY: lines only.';
}

/** @param {string} text @param {Candidate[]} candidates @returns {{ san: string, say: string } | null} */
export function parseGnomusMove(text, candidates) {
  const move = /MOVE:\s*(\S+)/i.exec(text);
  if (!move) return null;
  const want = bareCandidate(move[1]);
  const hit = candidates.find(c => bareCandidate(c.san) === want);
  if (!hit) return null;
  const say = /SAY:\s*([^\n]+)/i.exec(text)?.[1];
  return { san: hit.san, say: say ? plain(say) : '' };
}

/** @param {Facts} facts @param {Candidate[]} candidates */
export const askGnomusMove = async (facts, candidates) =>
  parseGnomusMove(await modelText(PLAYER_INSTRUCTIONS, gnomusMovePrompt(facts, candidates)), candidates);
