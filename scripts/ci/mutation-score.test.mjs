// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutationScore, outcomesOf } from './mutation-score.mjs';

const SCRIPT = fileURLToPath(new URL('./mutation-score.mjs', import.meta.url));
/** @param {Partial<Record<'caught' | 'timeout' | 'missed' | 'unviable', number>>} counts */
const summary = (counts) => ({ total_mutants: 0, caught: 0, timeout: 0, missed: 0, unviable: 0, ...counts });

test('timeouts count as detected and unviable mutants are left out of the score', () => {
  const score = mutationScore([summary({ caught: 8, timeout: 1, missed: 1, unviable: 5 })]);

  assert.deepEqual(score, { detected: 9, viable: 10, percent: 90 });
});

test('shards are summed before the score is taken', () => {
  const score = mutationScore([summary({ caught: 3, missed: 1 }), summary({ caught: 5, missed: 3 })]);

  assert.deepEqual(score, { detected: 8, viable: 12, percent: (8 / 12) * 100 });
});

test('a run with no viable mutant has no score', () => {
  assert.throws(() => mutationScore([summary({ unviable: 4 })]), /no viable mutants/);
});

test('a summary keeps only the counts the score uses', () => {
  const counts = { caught: 2, timeout: 1, missed: 3 };

  assert.deepEqual(outcomesOf(summary(counts), 'o.json'), counts);
});

test('a summary without non-negative integer caught, timeout and missed counts is rejected with its source', () => {
  const malformed = [
    { name: 'empty outcomes list', parsed: { outcomes: [] } },
    { name: 'not an object', parsed: null },
    { name: 'count as text', parsed: { ...summary({}), caught: '3' } },
    { name: 'negative count', parsed: summary({ missed: -1 }) },
    { name: 'fractional count', parsed: summary({ timeout: 0.5 }) },
  ];
  for (const { name, parsed } of malformed) {
    assert.throws(() => outcomesOf(parsed, 'o.json'), /^Error: not a cargo-mutants outcomes\.json: o\.json$/, name);
  }
});

/** @param {object[]} summaries @param {string} breakAt */
function runCli(summaries, breakAt) {
  const dir = mkdtempSync(join(tmpdir(), 'mutation-score-'));
  try {
    const files = summaries.map((s, i) => {
      const file = join(dir, `outcomes-${i}.json`);
      writeFileSync(file, JSON.stringify(s));
      return file;
    });
    return spawnSync(process.execPath, [SCRIPT, '--break', breakAt, ...files], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the command passes at the break threshold and reports the score', () => {
  const { status, stdout } = runCli([summary({ caught: 17, missed: 3 })], '85');

  assert.equal(status, 0);
  assert.match(stdout, /mutation score 85\.00% \(17 of 20 viable mutants detected\), break at 85%/);
});

test('the command fails below the break threshold', () => {
  const { status, stderr } = runCli([summary({ caught: 16, missed: 4 })], '85');

  assert.equal(status, 1);
  assert.match(stderr, /mutation score 80\.00% is below the break threshold of 85%/);
});

test('the command fails on a summary it cannot read instead of passing with no score', () => {
  const { caught: _omitted, ...withoutCaught } = summary({ caught: 17, missed: 3 });

  const { status, stdout, stderr } = runCli([withoutCaught], '85');

  assert.equal(status, 3);
  assert.equal(stdout, '');
  assert.match(stderr, /mutation score unavailable: not a cargo-mutants outcomes\.json: .*outcomes-0\.json/);
});

test('the command rejects a missing or non-numeric threshold as a usage error', () => {
  for (const breakAt of ['', 'high', '101']) {
    assert.equal(runCli([summary({ caught: 1 })], breakAt).status, 2, `--break ${JSON.stringify(breakAt)}`);
  }
});
