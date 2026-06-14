# Demo Walkthrough

This replaces the missing recorded demo video with a concise live-demo script and checklist. It is designed for a five-minute evaluation walkthrough.

## Setup

Install and build:

```bash
npm ci
npm run build
```

Start the multiplayer server:

```bash
npm run server
```

Start the browser app in a second terminal:

```bash
npm run dev
```

Open:

```text
http://localhost:5187/
```

For online bot testing with visible diagnostics:

```text
http://localhost:5187/?online=1&bot=1&netdebug=1
```

## Five-Minute Script

### 0:00-0:30 - Project Frame

Show the running app and summarize the pitch:

- Browser-first 3D Curveball-inspired duel.
- Built with TypeScript, Vite, Three.js, a Node WebSocket room server, and a WebRTC direct-room prototype.
- Objective is clear: win a first-to-7 paddle-ball match by controlling aim, pace, and spin.

### 0:30-1:15 - Local Gameplay

Demo local practice:

- Move the square paddle across the full goal wall.
- Click to serve.
- Flick before serving to show spin.
- Rally against the bot and point out spin, pace, score, rally count, audio, impact feedback, and glass-court presentation.

Talking point:

```text
The game loop is intentionally simple to understand, but the skill ceiling comes from paddle placement, flick timing, late spin, and reading depth in the tunnel.
```

### 1:15-2:15 - Multiplayer Room Flow

Open a second browser window or separate browser profile.

In window A:

- Click `CREATE`.
- Copy or read the room code.

In window B:

- Enter the room code.
- Click `JOIN`.

Demo:

- Both players enter the same authoritative room.
- Player 2 gets localized labels, camera side, and input wall.
- The room survives ordinary transient disconnects through reconnect tokens.

Talking point:

```text
The server owns the match simulation at 120 Hz. Clients predict local input immediately, interpolate the opponent, and reconcile authoritative serve/hit events.
```

### 2:15-3:00 - Online Bot And Diagnostics

Open:

```text
http://localhost:5187/?online=1&bot=1&netdebug=1
```

Demo:

- Serve and move aggressively.
- Show RTT, jitter, interpolation delay, correction values, route state, and room code in the debug overlay.

Talking point:

```text
Solo online bot mode lets one tester exercise the same server-authoritative path used by two-player online play without needing a second human.
```

### 3:00-3:45 - Direct/P2P Prototype

From the online panel, click `DIRECT`, or open:

```text
http://localhost:5187/?online=1&p2p=1&netdebug=1
```

With two browsers:

- Create the direct room.
- Join from the second browser.
- Point out route labels: server-signaling, P2P host, or P2P guest.

Talking point:

```text
Server-routed rooms remain the stable default. Direct P2P is query-gated for casual/private testing and uses the server only for room setup and signaling once the peer channels are ready.
```

### 3:45-4:30 - Engineering Quality

Show the verification commands:

```bash
npm run verify:simulation
npm run verify:physics
npm run verify:balance
npm run verify:p2p
npm run verify:multiplayer
npm run verify:multiplayer:browser
```

Mention:

- Deterministic shared simulation.
- Browser-level multiplayer coverage.
- Balance harness for rally lengths.
- Render verification for canvas output and slow-motion regressions.
- Server hardening with message limits, origin checks, room cleanup, health metrics, and graceful shutdown.

### 4:30-5:00 - Learning Process And Tradeoffs

Show:

- `docs/AI_DEVELOPMENT_PROCESS.md`
- `docs/DECISIONS.md`
- `docs/PROJECT_CONTEXT.md`
- `docs/MULTIPLAYER_REMAINING_WORK.md`

Close with:

```text
The project used AI to shorten the learning loop: compare unfamiliar stacks, identify failure modes, review network architecture, design verification, and turn one-off debugging into durable tests and docs.
```

## PRD Coverage Talking Points

| PRD area | What to show |
| --- | --- |
| Real-time multiplayer | Create/join room, authoritative server, prediction/interpolation. |
| Performance | Verification scripts, adaptive quality, fixed-step catch-up. |
| Platform | Browser app using Vite, TypeScript, and Three.js. |
| Engagement | First-to-7 objective, bot opponent, spin, pace, rhythm audio, match summary. |
| Learning methodology | `docs/AI_DEVELOPMENT_PROCESS.md`. |
| Setup and deployment | `README.md` and `docs/DEPLOYMENT.md`. |

## Do Not Overclaim

- Do not claim a recorded video is included. This file is the live-demo replacement.
- Do not claim public HTTPS/WSS deployment unless `npm run smoke:public` has passed against the final URL.
- Do not claim ranked/public anti-cheat is complete. Current ranked foundations exist, while host-authoritative P2P remains casual/private.
- If progression UI is not fully integrated at demo time, describe it as active work or a remaining PRD gap.
