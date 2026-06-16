# Glass Rhythm Curveball

A browser-first Three.js prototype for a ranked 3D paddle-ball game inspired by classic Curveball.

The visual target is the clean glass rhythm-court direction: a symmetric tunnel with no floor preference, full-wall goals, a freely moving square paddle, a moving depth perimeter, and a readable spin trail.

## Run

```bash
npm install
npm run dev
```

Open the local Vite URL, move the square paddle with the pointer, and click to serve.
Flick the paddle just before clicking to serve with spin.

## Online Multiplayer

Run the authoritative room server separately from Vite:

```bash
npm run server
```

Use the in-game online panel to create a room, quick-match with the next queued player, open the server ranked ladder, queue server-ranked matchmaking, join by code, start an online server-bot room, or create a direct/P2P setup room. Query links still work for direct testing: open `?online=1` to create a room, `?online=1&match=1` to queue quick match, `?online=1&ladder=1` to open the server ladder without creating a room, `?online=1&ranked=1` to queue a server-owned ranked match, or `?online=1&bot=1` to create an online room with player 2 controlled by the authoritative server bot.
When Vite is running on its dev ports, the browser defaults to `ws://localhost:8787/multiplayer`. For another server address, pass `?ws=ws://host:port/multiplayer`.

Online play uses a server-authoritative simulation with client-side smoothing: local paddle input is predicted immediately, opponent paddles interpolate through server samples, reliable serve/hit events reconcile and fast-forward the ball, and lower-rate snapshots recover drift. Ranked matchmaking and the public ladder stay server-owned: ratings live on the server, the browser stores only an opaque local profile token, and the in-game ladder reads back server standings.
Transient disconnects keep a player slot reserved briefly and the browser automatically resumes with a stored reconnect token when possible.
Deployment configuration, reverse proxy notes, and server hardening environment variables are documented in `docs/DEPLOYMENT.md`.

## Current Prototype

- Square paddle moves freely across the full near goal wall.
- Paddle movement has bounded speed and slight inertia, so strong shots can beat late defense.
- Entire near/far wall acts as the scoring surface.
- Paddle impact offset controls aim; paddle swipe velocity controls spin.
- Serves and rally hits use recent smoothed paddle swipe for spin.
- Bot opponent tracks and returns shots.
- Local practice carries a persistent ranked ladder with circuit promotions and rank-scaled bot pressure.
- Online mode supports two-player room create/join and solo online bot rooms over the authoritative WebSocket server with local prediction, opponent interpolation, correction blending, validated paddle movement, and short reconnect/resume.
- Symmetric glass tunnel, depth perimeter cue, spin trail, and minimal ranked HUD.
- Design rationale is tracked in `decisions.md`.

## Project Deliverables

- Learning process and AI methodology: `docs/AI_DEVELOPMENT_PROCESS.md`
- Deployment guide: `docs/DEPLOYMENT.md`
- Multiplayer roadmap and remaining work: `docs/MULTIPLAYER_REMAINING_WORK.md`

## Verify

Core checks:

```bash
npm run build
npm run verify:simulation
npm run verify:progression
npm run verify:balance
npm run verify:multiplayer
npm run smoke:public
```

`verify:balance` runs a deterministic bot-vs-bot rally distribution check and a 30 second perfect-tracking probe. Use `BALANCE_MATCHES=1000 npm run verify:balance` for the deeper audit run.
`smoke:public` expects `APP_URL`, `HEALTH_URL`, and `WS_URL` when checking a deployed environment.

With the dev server running:

```bash
npm run verify:render
```

This captures desktop and mobile screenshots and checks that the WebGL canvas is nonblank after a serve.
