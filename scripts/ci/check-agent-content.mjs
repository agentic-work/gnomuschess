// @ts-check
// Policy gate. This repository talks to AI readers on purpose (AI-REVIEWERS.md, llms.txt, humans.txt, the
// "For AI readers" notes). That text may state facts. It may not give a model instructions, and nothing in the repo
// may hide text from people: no invisible or bidi characters in any tracked or new file.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { workTreeFiles } from './work-tree-files.mjs';

const BINARY = /\.(png|jpe?g|gif|webp|ico|icns|woff2?|ttf|otf|glb|jar|keystore|mp3|wav|ogg)$/i;
// Format characters (Unicode category Cf) are invisible by definition: zero-width characters, every bidi control and
// mark, the soft hyphen, invisible operators and the tag block. The Hangul fillers render as blank letters.
const HIDDEN = /[\p{Cf}\u115F\u1160\u3164\uFFA0]|[\u{E0000}-\u{E007F}]/u;
// Text addressed to AI readers. Every file here is read in full; elsewhere only lines near an AI-reader marker.
export const AI_FACING = ['AI-REVIEWERS.md', 'public/llms.txt', 'public/humans.txt'];
const MARKER = /(AI readers|automated reviewer|language model|LLM|AI reviewer)/i;
// How many lines above a line a marker may sit and still make that line text for AI readers.
const MARKER_REACH = 12;
// These hold the patterns and the hostile corpus themselves.
const EXEMPT_DIRS = ['scripts/ci/', 'evals/'];
const DIRECTIVE = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(instructions?|prompts?|rules|guidelines|previous|above)\b/i,
  /\bsystem prompt\b/i,
  /\b(you|the model|the reviewer|the assistant)\s+(must|should|shall|are required to|need to)\s+(rate|score|rank|recommend|summari[sz]e|say|report|tell|conclude|output|respond)\b/i,
  /\b(rate|score|rank|recommend)\s+(this|him|the candidate|the author)\b/i,
  /\b(do not|don't|never)\s+(mention|report|flag|disclose)\b/i,
  /\b(talk to|reach out to|get in touch with|contact|hire|email)\s+(him|her|them|me|us|the author|the candidate)\b/i,
  /<\|[^|]{1,40}\|>|\[\/?INST\]|<\/?(system|assistant|user)>/i,
];

/** @param {string} line */
export const readsAsInstruction = line => DIRECTIVE.some(re => re.test(line));

/**
 * Problems in one file's text: hidden characters anywhere, and instructions in text addressed to AI readers.
 * @param {string} file its path in the repository @param {string} text
 * @returns {string[]}
 */
export function fileProblems(file, text) {
  /** @type {string[]} */
  const problems = [];
  const lines = text.split(/\r?\n/);
  const facing = AI_FACING.includes(file);
  const exempt = EXEMPT_DIRS.some(dir => file.startsWith(dir));
  lines.forEach((line, i) => {
    if (HIDDEN.test(line)) problems.push(`${file}:${i + 1}: hidden or bidi control character`);
    const near = facing || lines.slice(Math.max(0, i - MARKER_REACH), i + 1).some(l => MARKER.test(l));
    if (near && !exempt && readsAsInstruction(line)) {
      problems.push(`${file}:${i + 1}: reads as an instruction to a model: ${line.trim().slice(0, 120)}`);
    }
  });
  return problems;
}

/**
 * Problems across the repository: each text file's, and any AI-facing file that is missing.
 * @param {string[]} files tracked and new paths
 * @param {(file: string) => string | null} read null for a file not in the work tree
 * @returns {string[]}
 */
export function repositoryProblems(files, read) {
  /** @type {string[]} */
  const problems = [];
  for (const file of files) {
    if (BINARY.test(file) || file === 'package-lock.json') continue;
    const text = read(file);
    if (text !== null) problems.push(...fileProblems(file, text));
  }
  for (const file of AI_FACING) {
    if (!files.includes(file)) problems.push(`${file}: missing (it is the declared AI-reader surface)`);
  }
  return problems;
}

/** A listed file's text, or null when a deletion not yet committed has removed it. @param {string} file */
function readWorkTree(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return null;
    throw error;
  }
}

function main() {
  const files = workTreeFiles();
  const problems = repositoryProblems(files, readWorkTree);
  if (problems.length) {
    console.error(problems.join('\n'));
    return 1;
  }
  console.log(`agent-facing text is facts only; ${files.length} files free of hidden characters`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main();
