// @ts-check
// Mutation gate for cargo-mutants, which fails on any surviving mutant. The other tools in this repo (StrykerJS,
// Stryker.NET) break below a score, so this script gives Rust the same rule: score = detected / viable, where
// timeouts count as detected and unviable mutants (ones that do not compile) are left out.
//   node scripts/ci/mutation-score.mjs --break 85 mutants.out/outcomes.json [more shards...]
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const EXIT_BELOW_BREAK = 1;
const EXIT_USAGE = 2;
const EXIT_NO_SCORE = 3;

/** @typedef {{ caught: number, timeout: number, missed: number }} Outcomes the counts cargo-mutants writes */

/** @param {unknown} count */
const isCount = count => Number.isInteger(count) && /** @type {number} */ (count) >= 0;

/**
 * The counts in one parsed outcomes.json. A gate that sums missing fields would score NaN and pass, so anything
 * else is rejected here.
 * @param {unknown} parsed @param {string} source where it came from, for the error
 * @returns {Outcomes}
 */
export function outcomesOf(parsed, source) {
  const { caught, timeout, missed } = /** @type {Record<string, unknown>} */ (parsed ?? {});
  if (![caught, timeout, missed].every(isCount)) throw new Error(`not a cargo-mutants outcomes.json: ${source}`);
  return /** @type {Outcomes} */ ({ caught, timeout, missed });
}

/** @param {Outcomes[]} shards */
export function mutationScore(shards) {
  const detected = shards.reduce((sum, s) => sum + s.caught + s.timeout, 0);
  const viable = detected + shards.reduce((sum, s) => sum + s.missed, 0);
  if (viable === 0) throw new Error('no viable mutants: nothing was tested');
  return { detected, viable, percent: (detected / viable) * 100 };
}

/** @param {string} file */
const readOutcomes = file => outcomesOf(JSON.parse(readFileSync(file, 'utf8')), file);

/** @param {string[]} args */
function main(args) {
  const [flag, breakText, ...files] = args;
  const breakAt = Number(breakText);
  if (flag !== '--break' || !/^\d+(\.\d+)?$/.test(breakText ?? '') || breakAt > 100 || files.length === 0) {
    console.error('usage: mutation-score.mjs --break PERCENT outcomes.json [outcomes.json...]');
    return EXIT_USAGE;
  }
  let score;
  try {
    score = mutationScore(files.map(readOutcomes));
  } catch (error) {
    console.error(`mutation score unavailable: ${/** @type {Error} */ (error).message}`);
    return EXIT_NO_SCORE;
  }
  const { detected, viable, percent } = score;
  if (percent < breakAt) {
    console.error(`mutation score ${percent.toFixed(2)}% is below the break threshold of ${breakAt}%`);
    return EXIT_BELOW_BREAK;
  }
  const report = `mutation score ${percent.toFixed(2)}% (${detected} of ${viable} viable mutants detected)`;
  console.log(`${report}, break at ${breakAt}%`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main(process.argv.slice(2));
