// @ts-check
// The CI gate scripts as specifications: each table row is one input and the verdict the gate must reach.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { currentBody, missingSections, pullUrl } from './check-pr.mjs';

describe('check-pr: a PR description is a change record', () => {
  const complete = '## Intent\nFix it.\n## AI assistance\nNone.\n## Risk\nLow.\n## Test evidence\nnpm test\n';

  test('accepts a description with every section filled in', () => assert.deepEqual(missingSections(complete), []));

  test('names a section that is absent', () => {
    assert.deepEqual(missingSections(complete.replace('## Risk\nLow.\n', '')), ['Risk']);
  });

  test('names a section that holds only the template comment', () => {
    assert.deepEqual(missingSections(complete.replace('None.', '<!-- say how -->')), ['AI assistance']);
  });

  test('accepts a section that has text between two template comments', () => {
    const between = complete.replace('None.', '<!-- how -->An agent wrote the tests.<!-- which -->');

    assert.deepEqual(missingSections(between), []);
  });

  test('names every section of an empty description', () => {
    assert.deepEqual(missingSections(''), ['Intent', 'AI assistance', 'Risk', 'Test evidence']);
  });

  const PULL_URL = 'https://api.github.com/repos/agentic-work/gnomuschess/pulls/7';
  const pullRun = { GITHUB_REF: 'refs/pull/7/merge', GITHUB_REPOSITORY: 'agentic-work/gnomuschess' };
  /** @param {Response} response @param {Array<[string, RequestInit | undefined]>} [calls] @returns {typeof fetch} */
  const answering = (response, calls = []) => async (url, init) => {
    calls.push([String(url), init]);
    return response;
  };

  test('finds the pull request from the run itself, so the token only ever goes to the GitHub API', () => {
    assert.equal(pullUrl(pullRun), PULL_URL);
  });

  test('uses the API address the runner names, for a GitHub Enterprise server', () => {
    assert.equal(pullUrl({ ...pullRun, GITHUB_API_URL: 'https://ghe.example/api/v3' }),
      'https://ghe.example/api/v3/repos/agentic-work/gnomuschess/pulls/7');
  });

  for (const [why, env] of /** @type {Array<[string, Record<string, string>]>} */ ([
    ['a branch push', { ...pullRun, GITHUB_REF: 'refs/heads/main' }],
    ['a ref that only looks like a pull request', { ...pullRun, GITHUB_REF: 'refs/pull/7x/merge' }],
    ['no ref', { GITHUB_REPOSITORY: 'agentic-work/gnomuschess' }],
    ['no repository', { GITHUB_REF: 'refs/pull/7/merge' }],
    ['a repository that is not owner/name', { ...pullRun, GITHUB_REPOSITORY: 'agentic-work/gnomuschess/../x' }],
  ])) {
    test(`refuses a run with ${why}`, () => assert.throws(() => pullUrl(env), /not for a pull request/));
  }

  test('reads the description as it is now, not as the replayed event payload holds it', async () => {
    const calls = /** @type {Array<[string, RequestInit | undefined]>} */ ([]);
    const get = answering(Response.json({ body: complete }), calls);

    const body = await currentBody(PULL_URL, 'read-token', get);

    assert.equal(body, complete);
    assert.equal(calls[0]?.[0], PULL_URL);
    assert.equal(new Headers(calls[0]?.[1]?.headers).get('authorization'), 'Bearer read-token');
  });

  test('reads a description the author left empty as empty', async () => {
    assert.equal(await currentBody(PULL_URL, 'read-token', answering(Response.json({ body: null }))), '');
  });

  test('fails with the status when the API refuses', async () => {
    const refused = answering(new Response('', { status: 403, statusText: 'Forbidden' }));

    await assert.rejects(currentBody(PULL_URL, 'read-token', refused),
      { message: `GET ${PULL_URL}: 403 Forbidden` });
  });
});
