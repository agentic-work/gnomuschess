// @ts-check
// Supply-chain gate: every package in the lockfile resolves from the public npm registry with an integrity hash
// (no git, tarball-URL or file: dependencies sneaking in).
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REGISTRY = 'https://registry.npmjs.org/';

/**
 * @typedef {{ resolved?: string, integrity?: string, link?: boolean }} LockedPackage
 * @param {{ packages?: Record<string, LockedPackage> }} lock a parsed package-lock.json
 * @returns {string[]} one line per package that is not from the registry with a sha512 integrity hash
 */
export function lockfileProblems(lock) {
  /** @type {string[]} */
  const bad = [];
  for (const [name, p] of Object.entries(lock.packages ?? {})) {
    // "" is the project itself; a link is a workspace folder, not a download.
    if (!name || p.link) continue;
    if (!p.resolved?.startsWith(REGISTRY)) bad.push(`${name}: resolved from ${p.resolved ?? 'nowhere'}`);
    else if (!/^sha512-/.test(p.integrity ?? '')) bad.push(`${name}: no sha512 integrity`);
  }
  return bad;
}

function main() {
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const bad = lockfileProblems(lock);
  if (bad.length) {
    console.error(bad.join('\n'));
    return 1;
  }
  console.log(`${Object.keys(lock.packages).length - 1} packages, all from registry.npmjs.org with sha512 integrity`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main();
