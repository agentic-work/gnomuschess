// The Open Graph tags a build gets from the address it will be served at (VITE_SITE_URL).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { openGraph, openGraphTags } from '../server/openGraph.js';

/** @param {ReturnType<typeof openGraphTags>} tags */
const contents = tags => Object.fromEntries(tags.map(({ attrs }) => [attrs.property, attrs.content]));

describe('Open Graph tags', () => {
  /** @type {Array<[string, string, string, string]>} */
  const sites = [
    ['a site root', 'https://example.com', 'https://example.com/', 'https://example.com/icon.png'],
    ['a folder with its slash', 'https://example.com/chess/', 'https://example.com/chess/',
      'https://example.com/chess/icon.png'],
    ['a folder without its slash', 'https://example.com/chess', 'https://example.com/chess/',
      'https://example.com/chess/icon.png'],
  ];
  for (const [reason, site, url, image] of sites) {
    test(`a build for ${reason} names its page and image by absolute URL`, () => {
      const tags = openGraphTags(site);

      assert.deepEqual(contents(tags), { 'og:url': url, 'og:image': image });
      assert.deepEqual(tags.filter(tag => tag.tag !== 'meta' || tag.injectTo !== 'head'), []);
    });
  }

  test('a build for no known address gets no tag: a relative image URL is no Open Graph image', () => {
    assert.deepEqual(openGraphTags(undefined), []);
    assert.deepEqual(openGraphTags(''), []);
  });

  test('an address that is not an http or https URL fails the build', () => {
    for (const site of ['example.com/chess', 'ftp://example.com/', 'javascript:alert(1)']) {
      assert.throws(() => openGraphTags(site), { message: /VITE_SITE_URL/ }, site);
    }
  });

  test('the Vite plugin adds the tags to the page it transforms', () => {
    const plugin = openGraph('https://example.com/chess/');

    assert.deepEqual(plugin.transformIndexHtml(), openGraphTags('https://example.com/chess/'));
  });
});
