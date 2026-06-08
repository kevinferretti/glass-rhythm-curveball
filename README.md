# Glass Rhythm Curveball

A browser-first Three.js prototype for a ranked 3D paddle-ball game inspired by classic Curveball.

The visual target is the clean glass rhythm-court direction: a symmetric tunnel with no floor preference, full-wall goals, a freely moving square paddle, impact pulse rings, and a readable spin trail.

## Run

```bash
npm install
npm run dev
```

Open the local Vite URL, move the square paddle with the pointer, and click to serve.

## Current Prototype

- Square paddle moves freely across the full near goal wall.
- Entire near/far wall acts as the scoring surface.
- Ball curves from paddle velocity and impact offset.
- Bot opponent tracks and returns shots.
- Symmetric glass tunnel, wall pulse rings, spin trail, and minimal ranked HUD.

## Verify

With the dev server running:

```bash
npm run verify:render
```

This captures desktop and mobile screenshots and checks that the WebGL canvas is nonblank after a serve.
