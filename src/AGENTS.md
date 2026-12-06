# Web app (src/, server/, test/, index.html, vite.config.js, capacitor.config.json)

3D chess in the browser (three.js + Vite), also shipped in the macOS app and the Capacitor iOS/Android shells.

## Layout
- `src/chess.js`, `src/ai.js` - rules engine and search. Reference implementation for every port (`ports/SPEC.md`).
- `src/aiWorker.js` - engine in a Web Worker; `main.js` runs two (play + coach analysis).
- `src/main.js` - app entry: DOM wiring, move execution, UI state. `window.gnomus` (with `?app=1`) is used by the macOS app self-test (`native/app/SelfTest.swift`).
- `src/coachPanel.js` - the coach panel: chat log, questions, availability, last-move review; reads the game through a narrow `CoachHost`. `src/html.js` - `esc` for text put into `innerHTML`.
- `src/coach.js`, `src/openings.js` - coach: engine facts, offline answers, prompts for the on-device model at `/coach/*`.
- `src/agentClient.js` - browser side of the agent bridge (`?bridge=...&token=...` pairing stored in localStorage).
- `src/platform.js` - OS/shell detection and help text (wording shared with ports and native apps).
- `src/scene.js`, `fx.js`, `kills.js`, `pieces.js`, `props.js`, `audio.js`, `themes.js` - visuals and sound.
- `server/bridge.js`, `server/agents.js` - Node HTTP bridge that asks a local AI coding agent CLI for a move.

## Commands
- `npm test` - node:test suites in `test/` (CI runs this). No browser needed.
- `npx vite build` - production build into `dist/`. `npm run dev` for the dev server.
- `npm run bridge` (loopback) / `npm run bridge -- --lan` (prints a pairing token).

## Invariants
- Perft counts in `test/chess.test.js` must match; ports copy the same table.
- `bestMove` never adds noise to scores (bounds from a narrowed window are not exact; see `ai.js`).
- Bridge security is pinned by `test/bridge.test.js`: without a token the Host header must be
  `127.0.0.1`/`localhost` on the bridge's port and only local origins and `capacitor://localhost` get CORS;
  `/agent/move` requires `application/json` and an object body; one agent run at a time, cancelled when the
  caller hangs up; static files never resolve outside the root; agent paths are never sent to clients;
  paired (LAN) callers never see raw agent output; no request can crash the process.
- Agent prompts contain only engine-generated text: `Chess.load` accepts only strict FENs (`validFen`) and
  history is replayed and validated before prompting.
- Agent CLIs are spawned with an argv array (no shell), stdin closed, in a fresh empty temp directory, with
  the inside-an-agent env markers removed, within one 140 s budget for both attempts (the browser gives up
  at 150 s), at most 1 MiB per stream; output is cleaned (`cleanOutput`) before it is parsed. Tests inject a fake
  `run`; never invoke a real agent CLI from tests.
- The coach never lets the model invent moves: model replies must name an engine-listed move.
- `main.js` guards async engine and agent replies, animations and the promotion modal with `gen`; reset the
  position only through `resetPosition()` (bumps `gen`, cancels an agent request, closes the modal).
  `execute()` re-checks that a move is legal before playing it.
- `VITE_HOSTED=1` builds skip the `/coach` and `/agent` probes (`HOSTED` in coach.js and agentClient.js).

## Landmines
- `chess.js` `make`/`unmake` skip repetition keys; use `move`/`undo` for real game moves.
- Engine moves cross the worker boundary as `{from, to, promotion}` and are re-matched to legal moves.
- Visual files are large and untested: verify with `npx vite build` and a look in the browser.
