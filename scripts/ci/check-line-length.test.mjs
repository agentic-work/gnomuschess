// @ts-check
// The CI gate scripts as specifications: each table row is one input and the verdict the gate must reach.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_COLUMNS, TAB_WIDTH, longLines } from './check-line-length.mjs';

describe('check-line-length: C#, Go, C++, Rust and Swift fit in 120 columns', () => {
  test('passes a line of exactly the limit and reports one column more, with its place', () => {
    const text = `${'x'.repeat(MAX_COLUMNS)}\r\n${'y'.repeat(MAX_COLUMNS + 1)}`;

    assert.deepEqual(longLines('Cli.cs', text), [`Cli.cs:2: ${MAX_COLUMNS + 1} columns`]);
  });

  test('counts code points, not UTF-16 code units', () => {
    assert.deepEqual(longLines('Cli.cs', '\u{1f600}'.repeat(MAX_COLUMNS)), []);
  });

  test('expands a tab to the next multiple of TAB_WIDTH, as .editorconfig tells editors to show it', () => {
    const indentedToTheLimit = `\t${'x'.repeat(MAX_COLUMNS - TAB_WIDTH)}`;
    const indentedPastTheLimit = `\t${'x'.repeat(MAX_COLUMNS - TAB_WIDTH + 1)}`;
    const tabAfterText = `x\t${'y'.repeat(MAX_COLUMNS - TAB_WIDTH)}`;
    const text = [indentedToTheLimit, indentedPastTheLimit, tabAfterText].join('\n');

    assert.deepEqual(longLines('chess.go', text), [`chess.go:2: ${MAX_COLUMNS + 1} columns`]);
  });
});
