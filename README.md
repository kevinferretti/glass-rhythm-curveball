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

## Current Prototype

- Square paddle moves freely across the full near goal wall.
- Entire near/far wall acts as the scoring surface.
- Paddle impact offset controls aim; paddle swipe velocity controls spin.
- Serves start at the serving wall and can inherit recent paddle swipe for spin.
- Bot opponent tracks and returns shots.
- Symmetric glass tunnel, depth perimeter cue, spin trail, and minimal ranked HUD.
- Design rationale is tracked in `decisions.md`.

## Verify

With the dev server running:

```bash
npm run verify:render
```

This captures desktop and mobile screenshots and checks that the WebGL canvas is nonblank after a serve.
