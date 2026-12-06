import { loopbackOnly } from './server/devProxy.js';
import { openGraph } from './server/openGraph.js';

// /agent is proxied to the AI coding agent bridge (npm run bridge, 127.0.0.1:5198) and /coach to the local Apple
// Intelligence bridge (npm run coach, 127.0.0.1:5199), both for this computer only (server/devProxy.js).
// three.js gets a chunk of its own, so a release of the game does not make returning players download it again.
// That chunk alone is about 630 kB minified and the game cannot draw a frame without it, so the size warning sits
// just above it.
const CHUNK_SIZE_WARNING_KB = 700;

/** @type {import('vite').UserConfig} */
export default {
  plugins: [openGraph(process.env.VITE_SITE_URL)],
  build: {
    chunkSizeWarningLimit: CHUNK_SIZE_WARNING_KB,
    rolldownOptions: {
      output: { codeSplitting: { groups: [{ name: 'three', test: /[\\/]node_modules[\\/]three[\\/]/ }] } },
    },
  },
  server: {
    proxy: {
      '/agent': { target: 'http://127.0.0.1:5198', changeOrigin: true, bypass: loopbackOnly },
      '/coach': {
        target: 'http://127.0.0.1:5199', changeOrigin: true, bypass: loopbackOnly,
        rewrite: p => p.replace(/^\/coach/, ''),
      },
    },
  },
};
