// Open Graph wants absolute URLs (ogp.me), and link-preview scrapers drop a relative image. Only a build that knows
// where it will be served can give them: VITE_SITE_URL=https://example.com/chess/ npm run build. A build without
// it (the apps, a local build) carries no og:url or og:image at all.
const WEB_PROTOCOLS = new Set(['http:', 'https:']);
const IMAGE = 'icon.png';

/**
 * The address the build is served at, as a folder URL that relative paths resolve inside.
 * @param {string} siteUrl
 */
function siteFolder(siteUrl) {
  const site = URL.canParse(siteUrl) ? new URL(siteUrl) : null;
  if (!site || !WEB_PROTOCOLS.has(site.protocol)) throw new Error(`VITE_SITE_URL is no http(s) URL: ${siteUrl}`);
  if (!site.pathname.endsWith('/')) site.pathname += '/';
  return site;
}

/**
 * The og:url and og:image tags for a build served at `siteUrl`; none when it is unset or empty.
 * @param {string | undefined} siteUrl
 */
export function openGraphTags(siteUrl) {
  if (!siteUrl) return [];
  const site = siteFolder(siteUrl);
  return [
    { tag: 'meta', attrs: { property: 'og:url', content: site.href }, injectTo: /** @type {const} */ ('head') },
    { tag: 'meta', attrs: { property: 'og:image', content: new URL(IMAGE, site).href },
      injectTo: /** @type {const} */ ('head') },
  ];
}

/**
 * The Vite plugin that adds those tags to index.html.
 * @param {string | undefined} siteUrl
 */
export const openGraph = siteUrl => ({ name: 'gnomus-open-graph', transformIndexHtml: () => openGraphTags(siteUrl) });
