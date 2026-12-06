// Pairing a phone with the agent bridge from the settings form. agentClient keeps the pairing for the page's
// lifetime, so these steps share one app and run in order within a single test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootApp } from './support.js';

const PHONE = window => {
  Object.defineProperty(window.navigator, 'userAgent', { value: 'Mozilla/5.0 (Linux; Android 15)' });
};

test('desktop browsers have no pairing form', async t => {
  const app = await bootApp(t);
  assert.equal(app.$('pairForm').hidden, true);
});

test('a phone pairs from a pasted link, rejects anything else, and then asks the paired bridge', async t => {
  const agents = () => ({ body: { agents: [{ id: 'gemini', name: 'Gemini CLI', status: 'ready' }] } });
  const app = await bootApp(t, { before: PHONE, routes: { '/agent/agents': agents } });
  assert.equal(app.$('pairForm').hidden, false);
  const submit = link => {
    app.$('pairUrl').value = link;
    app.$('pairForm').requestSubmit();
  };
  const rejected = 'That is not a pairing link. Copy the whole http://… line the bridge printed.';

  submit('http://192.0.2.7:5198/?token=abc');
  assert.equal(app.$('agentStatus').textContent, rejected, 'no bridge parameter');
  submit('not a link at all');
  assert.equal(app.$('agentStatus').textContent, rejected, 'not a URL');
  submit('http://x/?bridge=javascript:alert(1)');
  assert.equal(app.$('agentStatus').textContent, rejected, 'not an http(s) bridge');

  submit('  http://x/?bridge=http://192.0.2.7:5198&token=abc  ');
  await app.advance(50);
  const lookup = app.net.calls.filter(c => c.path === '/agent/agents').at(-1);
  assert.equal(lookup.init.headers['X-Gnomus-Token'], 'abc');
  assert.equal(app.$('agentStatus').textContent, 'Found: Gemini CLI. Pick one as the Opponent above.');
});
