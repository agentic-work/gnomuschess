// @ts-check
// Intake gate: a pull request is a change record. Its description must say what the change is for, whether and how
// an AI coding agent helped, what could break, and how it was tested. Only pull requests are checked.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REQUIRED = ['Intent', 'AI assistance', 'Risk', 'Test evidence'];

/**
 * The required `## Heading` sections that are missing from a PR description or hold only template comments.
 * @param {string} body
 * @returns {string[]}
 */
export function missingSections(body) {
  return REQUIRED.filter(heading => {
    const section = body.match(new RegExp(`^##\\s+${heading}\\s*$([\\s\\S]*?)(?=^##\\s|$(?![\\s\\S]))`, 'mi'));
    return !(section?.[1] ?? '').replace(/<!--[\s\S]*?-->/g, '').trim();
  });
}

/**
 * The PR description as it is now. A re-run replays the event payload, which holds the description from when the
 * first run began, so the description is read from the API to let a re-run see a fixed one.
 * @param {{ pull_request?: { url?: string } }} event
 * @param {string} token a token that can read pull requests
 * @param {typeof fetch} get
 * @returns {Promise<string>}
 */
export async function currentBody(event, token, get = fetch) {
  const url = event.pull_request?.url;
  if (!url) throw new Error('the event has no pull request');
  const response = await get(url, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`GET ${url}: ${response.status} ${response.statusText}`);
  const pull = await response.json();
  return pull.body ?? '';
}

async function main() {
  if (process.env.GITHUB_EVENT_NAME !== 'pull_request') {
    console.log('not a pull request: nothing to check');
    return 0;
  }
  const { GITHUB_EVENT_PATH: eventPath, GITHUB_TOKEN: token } = process.env;
  if (!eventPath) throw new Error('GITHUB_EVENT_PATH is not set');
  if (!token) throw new Error('GITHUB_TOKEN is not set');
  const missing = missingSections(await currentBody(JSON.parse(readFileSync(eventPath, 'utf8')), token));
  if (missing.length) {
    console.error(`PR description is missing or empty: ${missing.map(h => `## ${h}`).join(', ')}`);
    console.error('Fill in the template in .github/pull_request_template.md.');
    return 1;
  }
  console.log('change record complete');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main();
