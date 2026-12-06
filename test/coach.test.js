// Coach logic: move tags, intents, engine answers and the language-model boundary (fetch is faked).
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Chess, START, uci } from '../src/chess.js';
import {
  CREDITS, aiStatus, askCoach, askGnomusMove, buildFacts, classifyMove, cleanReply, createCache, describeMove,
  engineAnswer, factsText,
  gnomusMovePrompt, intentOf, openAISettings, parseGnomusMove,
} from '../src/coach.js';

/** @typedef {import('../src/coach.js').Facts} Facts */
/** @typedef {import('../src/coach.js').Review} Review */

/** @param {Chess} c @param {string} u */
const find = (c, u) => {
  const m = c.moves().find(x => uci(x) === u);
  assert.ok(m, u);
  return m;
};
/** @param {string} fen @param {string} u */
const tags = (fen, u) => { const c = new Chess(fen); return describeMove(c, find(c, u)); };
/** @param {Partial<Parameters<typeof buildFacts>[0]>} [input] */
const facts = (input = {}) => buildFacts({ game: new Chess(), sanHistory: [], ...input });
/** @param {Partial<Review>} [changes] @returns {Review} */
const review = (changes = {}) => ({ san: 'Nf6', color: 'b', tags: [], loss: 0, bestSan: 'Nf6', ...changes });

describe('describeMove', () => {
  /** @type {Array<[string, string, string, string]>} */
  const cases = [
    ['a centre pawn', START, 'e2e4', 'stakes a claim in the centre'],
    ['a knight leaving the back rank', START, 'g1f3', 'develops the knight'],
    ['a black bishop leaving the back rank', 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2', 'f8c5',
      'develops the bishop'],
    ['a piece reaching the centre', '4k3/8/8/8/8/4N3/8/4K3 w - - 0 1', 'e3d5', 'centralises the knight'],
    ['a capture', '4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1', 'e4d5', 'captures the pawn on d5'],
    ['a promotion', '4k3/1P6/8/8/8/8/8/K7 w - - 0 1', 'b7b8n', 'promotes to a knight'],
    ['a check', '4k3/8/8/8/8/8/8/R3K3 w Q - 0 1', 'a1a8', 'gives check'],
    ['a mate', '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', 'a1a8', 'delivers checkmate'],
    ['kingside castling', 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'e1g1', 'castles kingside to safety'],
    ['queenside castling', 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'e1c1', 'castles queenside to safety'],
    ['a knight fork, most valuable target first', '4k3/2r1q3/8/8/8/4N3/8/7K w - - 0 1', 'e3d5',
      'forks the queen on e7 and the rook on c7'],
    ['a check that also hits two defended pieces', '2r5/2n1n3/5k2/8/8/4N3/8/7K w - - 0 1', 'e3d5',
      'forks the knight on e7 and the knight on c7'],
    ['a check plus one attacked piece', '8/2r1k3/8/8/8/4N3/8/7K w - - 0 1', 'e3d5', 'attacks the rook on c7'],
    ['an attack on a more valuable piece', '4k3/8/8/1q6/8/8/8/4KB2 w - - 0 1', 'f1e2', 'attacks the queen on b5'],
    ['an escape from attack', '4k3/8/8/3p4/4N3/8/8/4K3 w - - 0 1', 'e4c3', 'moves the knight out of danger'],
    ['a piece left hanging', '4k3/8/8/1p6/8/8/8/R3K3 w - - 0 1', 'a1a4', 'leaves the rook undefended on a4'],
  ];
  for (const [why, fen, u, tag] of cases) {
    test(`tags ${why}`, () => {
      const found = tags(fen, u);
      assert.ok(found.includes(tag), found.join(' | '));
    });
  }

  test('a fork of two pieces that are both defended and worth less than the forker is no fork', () => {
    const found = tags('4k3/8/1p1p4/2p1p3/8/3Q4/8/4K3 w - - 0 1', 'd3d4');
    assert.ok(!found.some(t => t.startsWith('forks') || t.startsWith('attacks')), found.join(' | '));
  });

  test('an attack on a defended pawn-or-less-valuable piece is not mentioned, and the king never hangs', () => {
    assert.deepEqual(tags('4k3/8/8/8/1n6/2p5/8/4K1Q1 w - - 0 1', 'g1f2'), []);
    assert.ok(!tags('4k3/8/8/3p4/8/8/8/4K3 w - - 0 1', 'e1e2').some(t => t.startsWith('leaves')));
  });

  test('leaves the position and side to move as they were', () => {
    const c = new Chess('4k3/2r1q3/8/8/8/4N3/8/7K w - - 0 1');
    describeMove(c, find(c, 'e3d5'));
    assert.equal(c.fen(), '4k3/2r1q3/8/8/8/4N3/8/7K w - - 0 1');
  });
});

describe('classifyMove', () => {
  /** @type {Array<[number, string]>} */
  const grades = [[0, 'the best move'], [10, 'the best move'], [11, 'a good move'], [49, 'a good move'],
    [50, 'an inaccuracy'], [119, 'an inaccuracy'], [120, 'a mistake'], [299, 'a mistake'], [300, 'a blunder']];
  for (const [loss, grade] of grades) {
    test(`a loss of ${loss} cp is ${grade}`, () => assert.equal(classifyMove(loss), grade));
  }
});

describe('intentOf', () => {
  /** @type {Array<[string, import('../src/coach.js').Intent]>} */
  const routes = [
    ['Who made you?', 'credits'], ['who built this', 'credits'], ['credits', 'credits'], ['Who wrote it', 'credits'],
    ['who is winning?', 'eval'], ['Who is winning, and why?', 'eval'], ['Why is controlling the centre important?',
      'concept'],
    ['what is a pin', 'concept'], ['Why did the AI play that?', 'why'], ['tell me the history of this opening',
      'history'],
    ['what should I play next', 'best'], ['how is my position', 'eval'], ['hello there', 'other'],
  ];
  for (const [question, intent] of routes) {
    test(`"${question}" is ${intent}`, () => assert.equal(intentOf(question), intent));
  }
});

describe('buildFacts', () => {
  test('converts engine scores to White\'s view and counts material', () => {
    const c = new Chess('4k3/8/8/8/8/8/8/R3K3 b - - 0 1');
    const f = buildFacts({ game: c, sanHistory: ['e4'], now: [{ san: 'Kd7', score: -500, mate: 0 }] });
    assert.deepEqual([f.fen, f.evalWhite, f.mate, f.material, f.top[0]?.tags, f.opening?.name],
      ['4k3/8/8/8/8/8/8/R3K3 b - - 0 1', 500, 0, { w: 5, b: 0 }, [], "King's Pawn Opening"]);
  });

  test('with no engine lines the evaluation is level and there is no mate', () => {
    const f = facts();
    assert.deepEqual([f.evalWhite, f.mate, f.top, f.last], [0, 0, [], null]);
  });
});

describe('engineAnswer', () => {
  test('credits come from fixed text, not the model', () => {
    assert.equal(engineAnswer('credits', facts()), CREDITS);
    assert.match(CREDITS, /AgenticWork LLC/);
    assert.match(CREDITS, /contact@gnomus\.ai/);
  });

  test('"why" explains the last move with the engine verdict', () => {
    const c = new Chess();
    const before = c.fen(), m = find(c, 'e2e4'), san = c.san(m);
    c.move(m);
    const f = buildFacts({ game: c, sanHistory: [san], now: [{ san: 'c5', score: -30, mate: 0 }],
      last: { san, color: 'w', tags: describeMove(new Chess(before), m), loss: 0, bestSan: 'e4' } });
    assert.equal(engineAnswer('why', f),
      'White played **e4**: it stakes a claim in the centre. The engine rates it as the best move. ' +
      "Position now: +0.30 from White's view, slightly better for White.");
  });

  test('"why" names the preferred move only when the played one lost more than a best move may', () => {
    /** @type {Array<[number, string | null]>} */
    const cases = [[4, null], [30, ' The engine slightly preferred **Nc6**.'], [140, ' The engine preferred **Nc6**.']];
    for (const [loss, sentence] of cases) {
      const why = engineAnswer('why', facts({ last: review({ loss, bestSan: 'Nc6' }) }));
      if (sentence) assert.ok(why.includes(sentence), why); else assert.ok(!why.includes('preferred'), why);
    }
    assert.ok(!engineAnswer('why', facts({ last: review({ loss: 200, bestSan: 'Nf6' }) })).includes('preferred'),
      'the move was the engine\'s own');
    assert.ok(!engineAnswer('why', facts({ last: review({ loss: 200, bestSan: undefined }) })).includes('preferred'),
      'no engine move known');
  });

  test('"why" before any move asks for one, and a tagless move quietly improves the position', () => {
    assert.equal(engineAnswer('why', facts()), 'No moves have been played yet. Make a move and ask me again!');
    assert.match(engineAnswer('why', facts({ last: review() })), /: it quietly improves the position\./);
  });

  test('"best" lists the engine lines with at most two tags, or says the game is over', () => {
    const f = facts({
      now: [{ san: 'e4', score: 30, mate: 0, tags: ['a', 'b', 'c'] }, { san: 'Qh5', score: 0, mate: 3 }],
    });
    assert.equal(engineAnswer('best', f),
      "Engine's top moves for White:\n1. **e4** (+0.30) — a, b\n2. **Qh5** (mate in 3)");
    assert.equal(engineAnswer('best', facts()), 'There are no legal moves: the game is over.');
  });

  test('"concept" explains a known idea and falls back to the engine lines', () => {
    assert.match(engineAnswer('concept', facts(), 'Why is controlling the centre important?'),
      /^The centre \(d4, e4, d5, e5\) matters/);
    assert.match(engineAnswer('concept', facts(), 'what is a pin'), /^A pin is/);
    assert.equal(engineAnswer('concept', facts(), 'what is zugzwang'), 'There are no legal moves: the game is over.');
  });

  test('"history" names the opening, or tells a chess-history fact that rotates with the move count', () => {
    assert.match(engineAnswer('history', facts({ sanHistory: ['e4'] })), /^\*\*King's Pawn Opening\*\*: /);
    const first = engineAnswer('history', facts({ sanHistory: [] }));
    const second = engineAnswer('history', facts({ sanHistory: ['a3'] }));
    assert.match(first, /alfil/);
    assert.notEqual(first, second);
  });

  test('"eval" gives the score, the material and any check; a mate names the winner', () => {
    const checked = buildFacts({
      game: new Chess('4k3/8/8/8/8/8/8/r3K3 w - - 0 1'), sanHistory: [], now: [{ san: 'Kd2', score: -900, mate: 0 }],
    });
    assert.equal(engineAnswer('eval', checked),
      "−9.00 from White's view, winning for Black. Material: White 0, Black 5. White is in check.");
    /** @type {Array<[number, string]>} */
    const verdicts = [
      [0, 'roughly equal'], [29, 'roughly equal'], [-30, 'slightly better for Black'],
      [100, 'clearly better for White'], [250, 'winning for White'],
    ];
    for (const [score, verdict] of verdicts) {
      assert.ok(engineAnswer('eval', facts({ now: [{ san: 'e4', score, mate: 0 }] })).includes(verdict), verdict);
    }
    const mateIn = (/** @type {number} */ mate) =>
      engineAnswer('eval', facts({ now: [{ san: 'Qh5', score: 0, mate }] }));
    assert.match(mateIn(2), /^White has a forced mate in 2\./);
    assert.match(mateIn(-3), /^Black has a forced mate in 3\./);
  });

  test('anything else gets the evaluation and the engine lines', () => {
    assert.equal(engineAnswer('other', facts()),
      "+0.00 from White's view, roughly equal.\nThere are no legal moves: the game is over.");
  });
});

describe('factsText', () => {
  test('summarises the position, the engine lines and the last move for the model', () => {
    const f = facts({ sanHistory: ['e4'], now: [{ san: 'c5', score: 20, mate: 0, tags: ['fights for d4'] },
      { san: 'Qh4', score: 0, mate: -2 }],
      last: review({ san: 'e4', color: 'w', tags: ['stakes a claim in the centre'], loss: 60, bestSan: 'd4' }) });
    assert.equal(factsText(f), [
      'Side to move: White (move 1). Status: playing.',
      'Moves so far: e4.',
      // The book notes end with a full stop and so does the line: the model is shown both, as it always has been.
      "Opening: King's Pawn Opening — The most popular first move in chess. " +
        'Bobby Fischer called 1.e4 "best by test"..',
      "Material: White 39, Black 39. Engine evaluation: +0.20 from White's view, roughly equal.",
      'Engine top moves for White: c5 (+0.20; fights for d4) | Qh4 (mate in 2).',
      'Last move: White played e4 — stakes a claim in the centre; engine verdict: an inaccuracy; ' +
        'engine preferred d4.',
    ].join('\n'));
  });

  test('says when nothing is known yet', () => {
    const text = factsText(buildFacts({ game: new Chess('4k3/8/8/8/8/8/8/r3K3 w - - 0 1'), sanHistory: [],
      last: review({ loss: 0 }) }));
    assert.match(text, /Status: playing, in check\./);
    assert.match(text, /Moves so far: \(none\)\./);
    assert.match(text, /Opening: not in book\./);
    assert.match(text, /Engine top moves for White: none\./);
    assert.match(text, /Last move: Black played Nf6; engine verdict: the best move\.$/);
  });
});

describe('createCache', () => {
  test('is an LRU: reading an entry makes it recent, and the least recent goes first', () => {
    const c = createCache(2);
    c.set('a', 1);
    c.set('b', 2);
    assert.equal(c.get('a'), 1);
    c.set('c', 3);
    assert.deepEqual([c.has('a'), c.has('b'), c.has('c'), c.size], [true, false, true, 2]);
  });

  test('misses return undefined and overwriting keeps the size', () => {
    const c = createCache(2);
    assert.equal(c.get('x'), undefined);
    assert.equal(c.set('x', 1), 1);
    c.set('x', 2);
    assert.deepEqual([c.get('x'), c.size], [2, 1]);
  });
});

test('cleanReply strips role labels and echoed dialogue', () => {
  assert.equal(cleanReply('Gnomus: Nf6 develops a knight.'), 'Nf6 develops a knight.');
  assert.equal(cleanReply('Coach: Good move.\n\nPlayer: Why?\n\nGnomus: Because.'), 'Good move.');
  assert.equal(cleanReply('  Plain answer.  '), 'Plain answer.');
});

const CANDIDATES = [{ san: 'Nf3', score: 30 }, { san: 'e5', score: 20 }, { san: 'Qh5+', score: -10 }];

describe('Gnomus AI as the opponent', () => {
  test('parseGnomusMove reads MOVE and SAY and only accepts listed moves', () => {
    assert.deepEqual(parseGnomusMove('MOVE: Nf3\nSAY: Your king looks cold.', CANDIDATES), { san: 'Nf3',
      say: 'Your king looks cold.' });
    assert.deepEqual(parseGnomusMove('MOVE: **e5**\nSAY: "Centre is mine!"', CANDIDATES), { san: 'e5',
      say: 'Centre is mine!' });
    assert.equal(parseGnomusMove('MOVE: Qh5\nSAY: Check!', CANDIDATES)?.san, 'Qh5+', 'check suffix optional');
    assert.equal(parseGnomusMove('MOVE: Ke9\nSAY: hm', CANDIDATES), null, 'unlisted move rejected');
    assert.equal(parseGnomusMove('I think Nf3.', CANDIDATES), null, 'no MOVE line');
    assert.deepEqual(parseGnomusMove('MOVE: e5', CANDIDATES), { san: 'e5', say: '' });
  });

  test('gnomusMovePrompt lists every candidate from the mover\'s view and the reply format', () => {
    const asBlack = gnomusMovePrompt(buildFacts({ game: new Chess('4k3/8/8/8/8/8/8/4K3 b - - 0 1'), sanHistory: [] }),
      CANDIDATES);
    assert.match(asBlack,
      /You are playing Black\. Candidate moves, best first: Nf3 \(−0\.30\), e5 \(−0\.20\), Qh5\+ \(\+0\.10\)\./);
    assert.match(asBlack, /Reply with MOVE: and SAY: lines only\.$/);
    assert.match(gnomusMovePrompt(facts(), CANDIDATES), /Nf3 \(\+0\.30\)/);
  });
});

describe('the on-device model boundary', () => {
  const realFetch = globalThis.fetch;
  /** @type {Array<[string, RequestInit | undefined]>} */
  let calls = [];
  /** @param {(n: number) => Response | Promise<Response>} reply */
  const fakeFetch = reply => {
    calls = [];
    globalThis.fetch = /** @type {typeof fetch} */ (async (input, init) => {
      calls.push([String(input), init]);
      return reply(calls.length);
    });
  };
  beforeEach(() => fakeFetch(() => Response.json({ text: 'Coach: fine.' })));
  afterEach(() => { globalThis.fetch = realFetch; });

  test('askCoach sends the engine facts and the question to the model', async () => {
    fakeFetch(() => Response.json({ text: 'answer' }));
    await askCoach('What now?', facts({ sanHistory: ['x'] }));
    const sent = JSON.parse(String(calls[0]?.[1]?.body));
    assert.match(sent.prompt,
      /^ENGINE FACTS\n[\s\S]*\n\nENGINE SUMMARY FOR THIS QUESTION\n[\s\S]*\n\nPLAYER QUESTION\nWhat now\?$/);
    assert.match(sent.instructions, /^You are Gnomus AI, the chess coach/);
  });

  test('askCoach removes the speaker label from the reply', async () => {
    fakeFetch(() => Response.json({ text: 'Coach: answer' }));
    assert.equal(await askCoach('Any tips?', facts()), 'answer');
  });

  test('askCoach answers the same question about the same position from its cache', async () => {
    fakeFetch(n => Response.json({ text: `answer ${n}` }));
    const f = facts({ sanHistory: ['cache'] });
    await askCoach('Where next?', f);
    assert.equal(await askCoach('  where next?', f), 'answer 1');
    assert.equal(calls.length, 1);
  });

  test('askCoach keys its cache on the position, so a different position with the same history is asked again',
    async () => {
    fakeFetch(n => Response.json({ text: `answer ${n}` }));
    const other = buildFacts({ game: new Chess('4k3/8/8/8/8/8/8/4K2R w K - 0 1'), sanHistory: [] });
    assert.equal(await askCoach('is this good?', facts()), 'answer 1');
    assert.equal(await askCoach('is this good?', other), 'answer 2');
  });

  test('askCoach answers "who made you?" itself, without the model', async () => {
    assert.equal(await askCoach('Who made you?', facts()), CREDITS);
    assert.equal(calls.length, 0);
  });

  test('a model error surfaces its message, or the HTTP status text when the body is not JSON', async () => {
    fakeFetch(() => Response.json({ error: 'model busy' }, { status: 503 }));
    await assert.rejects(askCoach('why?', facts({ sanHistory: ['a'] })), { message: 'model busy' });
    fakeFetch(() => new Response('<html>oops</html>', { status: 502, statusText: 'Bad Gateway' }));
    await assert.rejects(askCoach('why?', facts({ sanHistory: ['b'] })), { message: 'Bad Gateway' });
    fakeFetch(() => Response.json({ nothing: true }));
    await assert.rejects(askCoach('why?', facts({ sanHistory: ['c'] })), { message: 'the coach sent no answer' });
  });

  test('askGnomusMove plays only a listed candidate', async () => {
    fakeFetch(() => Response.json({ text: 'MOVE: e5\nSAY: Mine!' }));
    assert.deepEqual(await askGnomusMove(facts(), CANDIDATES), { san: 'e5', say: 'Mine!' });
    assert.match(JSON.parse(String(calls[0]?.[1]?.body)).instructions, /cheeky but good-natured gnome/);
  });

  /** @type {Array<[string, (n: number) => Response | Promise<Response>, import('../src/coach.js').AiStatus]>} */
  const statuses = [
    ['available', () => Response.json({ available: true }), { ok: true }],
    ['switched off', () => Response.json({ available: false, reason: 'Turn on Apple Intelligence' }),
      { ok: false, reason: 'Turn on Apple Intelligence' }],
    ['not running (HTTP error)', () => new Response('', { status: 404 }), { ok: false,
      reason: 'Gnomus AI is not running. Open Gnomus Chess.app (or run npm run coach for the browser version).' }],
    ['unreachable', () => Promise.reject(new TypeError('fetch failed')), { ok: false,
      reason: 'Gnomus AI is not running. Open Gnomus Chess.app (or run npm run coach for the browser version).' }],
  ];
  for (const [why, reply, status] of statuses) {
    test(`aiStatus reports a coach that is ${why}`, async () => {
      fakeFetch(reply);
      assert.deepEqual(await aiStatus(false), status);
      assert.equal(calls[0]?.[0], '/coach/health');
    });
  }

  test('a hosted build never probes for the coach', async () => {
    assert.equal((await aiStatus(true)).ok, false);
    await openAISettings(true);
    assert.equal(calls.length, 0);
  });

  test('openAISettings posts to the coach and ignores a failure, which the status text already explains', async () => {
    await openAISettings(false);
    assert.deepEqual([calls[0]?.[0], calls[0]?.[1]?.method], ['/coach/open-settings', 'POST']);
    fakeFetch(() => Promise.reject(new TypeError('fetch failed')));
    await openAISettings(false);
  });

  test('the defaults follow the build: a test build is not hosted', async () => {
    await openAISettings();
    assert.equal(calls.length, 1);
    fakeFetch(() => Response.json({ available: true }));
    assert.deepEqual(await aiStatus(), { ok: true });
  });
});
