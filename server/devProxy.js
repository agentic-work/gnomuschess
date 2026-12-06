// `vite --host` puts the dev server on the network. Neither local server can tell a remote caller from a local
// page on its own: an unpaired bridge trusts the Origin, which any non-browser client can set, and changeOrigin
// rewrites the Host header to the coach's own, so its Host check passes too. So the dev proxy itself admits only
// callers on this computer.
const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/;

/**
 * The `bypass` of Vite's /agent and /coach proxies: undefined forwards the request, false answers it with a 404.
 * @param {import('node:http').IncomingMessage} req
 * @returns {false | undefined}
 */
export const loopbackOnly = req => (LOOPBACK.test(req.socket.remoteAddress ?? '') ? undefined : false);
