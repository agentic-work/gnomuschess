// @ts-check
// Line-length gate for the languages whose formatter does not wrap, or leaves comments and strings alone: ESLint and
// ruff hold JavaScript and Python to 120 columns, and this holds C#, Go, C++, Rust and Swift to the same. The
// Capacitor projects (ios/, android/) are generated from templates and left as generated.
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { workTreeFiles } from './work-tree-files.mjs';

export const MAX_COLUMNS = 120;
/** Matches tab_width in .editorconfig, which GitHub and editors use to draw the tabs gofmt indents with. */
export const TAB_WIDTH = 4;
const SOURCES = ['*.cs', '*.go', '*.cpp', '*.hpp', '*.rs', '*.swift', ':!ios/', ':!android/'];

/**
 * The width of a line as an editor draws it: one column per code point, and a tab out to the next tab stop.
 * @param {string} line
 */
const columnsOf = line => [...line].reduce(
  (column, char) => (char === '\t' ? column + TAB_WIDTH - (column % TAB_WIDTH) : column + 1), 0);

/**
 * The lines of one file that pass MAX_COLUMNS, as `file:line: n columns`.
 * @param {string} file @param {string} text
 * @returns {string[]}
 */
export const longLines = (file, text) => text.split(/\r?\n/).flatMap((line, i) => {
  const columns = columnsOf(line);
  return columns > MAX_COLUMNS ? [`${file}:${i + 1}: ${columns} columns`] : [];
});

function main() {
  const files = workTreeFiles(SOURCES).filter(file => existsSync(file));
  const problems = files.flatMap(file => longLines(file, readFileSync(file, 'utf8')));
  if (problems.length) {
    console.error(problems.join('\n'));
    return 1;
  }
  console.log(`${files.length} C#, Go, C++, Rust and Swift files fit in ${MAX_COLUMNS} columns`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main();
