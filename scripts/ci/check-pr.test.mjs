// @ts-check
// The CI gate scripts as specifications: each table row is one input and the verdict the gate must reach.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { currentBody, missingSections } from './check-pr.mjs';

describe('check-pr: a PR description is a change record', () => {
  const complete = '## Intent\nFix it.\n## AI assistance\nNone.\n## Risk\nLow.\n## Test evidence\nnpm test\n';

  test('accepts a description with every section filled in', () => assert.deepEqual(missingSections(complete), []));

  test('names a section that is absent', () => {
    assert.deepEqual(missingSections(complete.replace('## Risk\nLow.\n', '')), ['Risk']);
  });

  test('names a section that holds only the template comment', () => {
    assert.deepEqual(missingSections(complete.replace('None.', '<!-- say how -->')), ['AI assistance']);
  });

  test('names every section of an empty description', () => {
    assert.deepEqual(missingSections(''), ['Intent', 'AI assistance', 'Risk', 'Test evidence']);
  });

  const PULL_URL = 'https://api.github.com/repos/agentic-work/gnomuschess/pulls/7';
  const replayedEvent = { pull_request: { url: PULL_URL, body: 'the description when the run began' } };
  /** @param {Response} response @param {Array<[string, RequestInit | undefined]>} [calls] @returns {typeof fetch} */
  const answering = (response, calls = []) => async (url, init) => {
    calls.push([String(url), init]);
    return response;
  };

  test('reads the description as it is now, not as the replayed event payload holds it', async () => {
    const calls = /** @type {Array<[string, RequestInit | undefined]>} */ ([]);
    const get = answering(Response.json({ body: complete }), calls);

    const body = await currentBody(replayedEvent, 'read-token', get);

    assert.equal(body, complete);
    assert.equal(calls[0]?.[0], PULL_URL);
    assert.equal(new Headers(calls[0]?.[1]?.headers).get('authorization'), 'Bearer read-token');
  });

  test('reads a description the author left empty as empty', async () => {
    assert.equal(await currentBody(replayedEvent, 'read-token', answering(Response.json({ body: null }))), '');
  });

  test('fails with the status when the API refuses', async () => {
    const refused = answering(new Response('', { status: 403, statusText: 'Forbidden' }));

    await assert.rejects(currentBody(replayedEvent, 'read-token', refused),
      { message: `GET ${PULL_URL}: 403 Forbidden` });
  });

  test('fails on an event that is not about a pull request', async () => {
    await assert.rejects(currentBody({}, 'read-token', answering(Response.json({}))), /no pull request/);
  });
});
