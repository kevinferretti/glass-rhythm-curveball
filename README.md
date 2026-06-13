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

Open `?online=1` on the Vite URL to create a room. The URL is updated with a `room` code after creation; open that URL in a second browser to join as the opponent.
When Vite is running on its dev ports, the browser defaults to `ws://localhost:8787/multiplayer`. For another server address, pass `?ws=ws://host:port/multiplayer`.

Online play uses a server-authoritative simulation with client-side smoothing: local paddle input is predicted immediately, opponent paddles interpolate through server samples, reliable serve/hit events reconcile and fast-forward the ball, and lower-rate snapshots recover drift.
Transient disconnects keep a player slot reserved briefly and the browser automatically resumes with a stored reconnect token when possible.

## Current Prototype

- Square paddle moves freely across the full near goal wall.
- Entire near/far wall acts as the scoring surface.
- Paddle impact offset controls aim; paddle swipe velocity controls spin.
- Serves start at the serving wall and can inherit recent paddle swipe for spin.
- Bot opponent tracks and returns shots.
- Online mode supports two-player room create/join over the authoritative WebSocket server with local prediction, opponent interpolation, correction blending, validated paddle movement, and short reconnect/resume.
- Symmetric glass tunnel, depth perimeter cue, spin trail, and minimal ranked HUD.
- Design rationale is tracked in `decisions.md`.

## Verify

Core checks:

```bash
npm run build
npm run verify:simulation
npm run verify:multiplayer
```

With the dev server running:

```bash
npm run verify:render
```

This captures desktop and mobile screenshots and checks that the WebGL canvas is nonblank after a serve.
