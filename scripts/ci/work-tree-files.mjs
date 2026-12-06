// @ts-check
// The files the file-scanning gates read: what a commit of the work tree would hold, so a run before `git add` checks
// new files too.
import { execFileSync } from 'node:child_process';

/**
 * Tracked and new files that match the pathspecs, leaving out ignored ones. A tracked file deleted but not yet
 * committed is still listed, with no file behind it.
 * @param {string[]} [pathspecs] every file when empty
 * @returns {string[]}
 */
export function workTreeFiles(pathspecs = []) {
  const args = ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...pathspecs];
  const listed = execFileSync('git', args, { encoding: 'utf8' });
  return [...new Set(listed.split('\0'))].filter(Boolean);
}
