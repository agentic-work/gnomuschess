// @ts-check
// Intake gate: a pull request is a change record. Its description must say what the change is for, whether and how
// an AI coding agent helped, what could break, and how it was tested. Only pull requests are checked.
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
    // Filled in means some text outside the template's comments. The text is only measured, never rendered.
    return (section?.[1] ?? '').split(/<!--[\s\S]*?-->/).every(part => !part.trim());
  });
}

const PULL_REF = /^refs\/pull\/(\d+)\/merge$/;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;

/**
 * The API address of the pull request this run is for. It is built from what the runner says about the run, never
 * from a file, so the token below is only ever sent to the GitHub API.
 * @param {Record<string, string | undefined>} env the workflow run's environment
 * @returns {string}
 */
export function pullUrl(env) {
  const number = PULL_REF.exec(env.GITHUB_REF ?? '')?.[1];
  const repository = env.GITHUB_REPOSITORY ?? '';
  if (!number || !REPOSITORY.test(repository)) throw new Error('the run is not for a pull request');
  return `${env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${repository}/pulls/${number}`;
}

/**
 * The PR description as it is now. A re-run replays the event payload, which holds the description from when the
 * first run began, so the description is read from the API to let a re-run see a fixed one.
 * @param {string} url the pull request's API address, from pullUrl
 * @param {string} token a token that can read pull requests
 * @param {typeof fetch} get
 * @returns {Promise<string>}
 */
export async function currentBody(url, token, get = fetch) {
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
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GITHUB_TOKEN is not set');
  const missing = missingSections(await currentBody(pullUrl(process.env), token));
  if (missing.length) {
    console.error(`PR description is missing or empty: ${missing.map(h => `## ${h}`).join(', ')}`);
    console.error('Fill in the template in .github/pull_request_template.md.');
    return 1;
  }
  console.log('change record complete');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main();
