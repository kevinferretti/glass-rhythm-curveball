# AI Development Process

This document is the PRD's learning-process deliverable for Glass Rhythm Curveball. It is a retrospective artifact derived from the repository history, project documentation, and current implementation. It is not a verbatim export of every AI conversation.

The goal was to show a repeatable method for entering an unfamiliar domain, learning the critical concepts quickly, and shipping a playable multiplayer game with production-quality engineering practices.

## Project Goal

Build a browser-first multiplayer 3D paddle-ball game inspired by classic Curveball:

- Real-time multiplayer with responsive local control.
- Low-latency play with prediction, interpolation, and correction.
- A polished 3D presentation using Three.js.
- Clear match objectives, skill expression, and readable shot mechanics.
- A codebase structured enough to keep improving after the project week.

## Chosen Stack

- **Platform:** Browser.
- **Language:** TypeScript.
- **Rendering:** Three.js.
- **App tooling:** Vite.
- **Authoritative multiplayer:** Node.js WebSocket server using `ws`.
- **Direct-room prototype:** WebRTC DataChannels with a WebSocket signaling path.
- **Verification:** TypeScript scripts plus Playwright-driven browser checks.

The PRD's browser path suggests Socket.io. This project used `ws` instead because the protocol needed explicit reliable and unreliable/sequenced channels, deterministic server-authoritative simulation, and a clean path to WebRTC DataChannels. That choice increased protocol ownership, but it made the transport model clearer for prediction, snapshots, P2P signaling, and later WebTransport options.

## Learning Strategy

The learning process was organized around reducing unfamiliar game-development problems into smaller technical questions:

1. **Choose the smallest playable core.**
   The first target was a local 3D paddle-ball loop: paddle movement, ball motion, wall bounces, scoring, and a bot opponent.

2. **Separate deterministic gameplay from rendering early.**
   Game rules moved into shared TypeScript modules so browser prediction and server authority could execute the same simulation without Three.js.

3. **Use AI as a reviewer, not only a code generator.**
   AI was most useful when asked to identify failure modes, compare architecture choices, design verification strategies, and challenge assumptions about network feel.

4. **Convert each hard-won lesson into tests or durable docs.**
   Multiplayer behavior, physics, render motion, balance, and P2P behavior became repeatable verification commands instead of one-off manual checks.

5. **Keep visual polish tied to gameplay readability.**
   Bloom, fog, glass, trails, rhythm audio, and impact effects were tuned around judging depth, timing, spin, and contact rather than just adding spectacle.

## Daily Progress Log

### Day 1: Stack Selection And Playable Core

- Compared browser, Godot, and Unity paths against the project constraints.
- Chose the browser path because TypeScript, Vite, and Three.js allowed fast iteration and easy sharing.
- Built the first local Curveball-style loop with a 3D tunnel, square paddle, ball motion, wall bounces, scoring, and bot practice.
- Captured early product direction in `decisions.md`.

### Day 2: Architecture And Render Confidence

- Split the prototype into focused modules for game rules, rendering, input, UI, and debugging.
- Added browser-space render verification so canvas output could be checked automatically.
- Started treating debug snapshots as a contract for visual QA and later multiplayer diagnostics.
- Identified that render-only state would block server-authoritative multiplayer, which drove the next refactor.

### Day 3: Headless Simulation And WebSocket Rooms

- Moved gameplay into a plain-data, headless simulation.
- Added shared state, vector helpers, deterministic events, and fixed-tick updates.
- Built the first Node/WebSocket multiplayer room server.
- Added create/join room flow, authoritative serve/hit/score events, and basic state synchronization.

### Day 4: Network Feel And Reliability

- Added local prediction so the player paddle and shot response did not wait for server round trips.
- Added opponent interpolation, authoritative event reconciliation, safety snapshots, and correction blending.
- Added reconnect tokens and short resumable player slots.
- Added solo online bot rooms so multiplayer feel could be tested without a second human.
- Hardened the server with limits, heartbeat, cleanup, and health metrics.

### Day 5: P2P Exploration

- Kept WebSocket server-authoritative rooms as the stable baseline.
- Added room-scoped WebRTC signaling for offer, answer, ICE candidates, and peer-ready messages.
- Built a browser PeerConnection adapter with reliable and unreliable/sequenced DataChannels.
- Added a query-gated host-authoritative direct room prototype for casual/private testing.
- Added route diagnostics so testers can distinguish server-routed, P2P setup, host, guest, and failure states.

### Day 6: Game Feel, Polish, And Performance

- Tuned paddle response, spin, late-breaking curve, paddle size, bot offense, and rally balance.
- Added procedural rhythm audio and music-reactive wall bars.
- Reworked glass visuals, arena boundaries, hit feedback, score hold, camera punch, and trail rendering for clearer impact readability.
- Added adaptive pixel ratio, pooled geometry buffers, hidden-page pause behavior, and fixed-step catch-up safeguards.
- Added balance, physics, render, simulation, multiplayer, and P2P verification scripts.

### Day 7: Submission Readiness

- Added deployment guidance for static hosting plus a separate multiplayer/health process.
- Added public smoke-check tooling for app, health, and WebSocket endpoints.
- Audited the repo against the PRD and identified remaining submission gaps:
  - Public HTTPS/WSS deployment still needs final proof.
  - Load/concurrent-room stress testing is not yet a dedicated artifact.
  - A final recorded demo video is not included.
  - Progression work needs to be presented honestly according to its integration status.
- Added this learning-process document and a live demo walkthrough guide.

## Representative AI Prompts

These are representative prompts and prompt patterns used to guide the work. They are written so the process can be repeated even without the original chat transcript.

### Stack And Architecture

```text
Compare Phaser 3, Three.js, Godot, and Unity for a one-week multiplayer game project. The game is a 3D Curveball-style paddle duel with real-time online play, browser accessibility, and a need for fast iteration. Recommend a stack and call out the biggest risks.
```

```text
Review this TypeScript/Three.js game structure. I want to add server-authoritative multiplayer. Which modules need to become render-agnostic, and what state should be serializable?
```

### Multiplayer Design

```text
Design a server-authoritative WebSocket protocol for a two-player real-time paddle game. Include room creation, join by code, authoritative events, snapshots, input messages, reconnects, and basic abuse controls.
```

```text
The local paddle feels delayed online even though RTT is acceptable. Given local prediction, 30 Hz paddle samples, 15 Hz snapshots, and reliable hit events, what metrics should I expose and what should I tune first?
```

### Verification

```text
Create a verification plan for a browser WebGL game where visual regressions, slow-motion simulation, and canvas blankness are common risks. The test should run under Playwright and collect debug snapshots from the page.
```

```text
Review this fixed-step loop for failure modes on low-FPS devices and background tabs. I need real elapsed time to be honored without allowing an unbounded spiral of death.
```

### Game Feel

```text
In a Curveball-style paddle game, rallies last too long because the paddle tracks perfectly and the bot predicts every shot. Suggest deterministic mechanics that create skill-based misses without adding random powerups.
```

```text
Audit this spin model. Pointer events arrive near 60 Hz, simulation runs at 120 Hz, and rally hits sometimes see zero instantaneous velocity. How should spin input be smoothed while preserving flick serves?
```

### Visual And Audio Polish

```text
Critique this glass tunnel visual direction for gameplay readability. Which effects help depth, timing, spin, and contact, and which effects risk making the scene blurry or noisy?
```

```text
Design a procedural Web Audio layer for a rhythm-themed paddle game. Audio should react to serves, hits, bounces, scores, rally count, ball depth, and pace, while respecting browser gesture policies.
```

### Project Audit

```text
Read the PRD and compare it to the current repository. Identify concrete gaps with file references, separating product gaps, documentation gaps, deployment gaps, and implementation gaps.
```

## AI Techniques That Helped

- **Ask for tradeoffs before implementation.**
  This helped avoid overfitting to the first idea, especially around Socket.io vs raw WebSocket, WebSocket vs WebRTC, and server-authoritative vs host-authoritative modes.

- **Ask for failure modes.**
  Multiplayer and rendering work improved when AI was prompted to find what would break under latency, low frame rate, tab suspension, reconnection, and headless browser tests.

- **Turn critiques into acceptance checks.**
  Instead of accepting "feels better" as done, AI-generated review questions became deterministic probes like `verify:balance`, `verify:render`, and browser multiplayer checks.

- **Use AI to explain unfamiliar APIs, then keep ownership local.**
  AI accelerated learning around Three.js materials, Web Audio, WebSocket lifecycle, and WebRTC signaling, but the implementation stayed aligned with project-specific module boundaries.

- **Document decisions immediately.**
  Once a direction proved durable, it moved into `docs/DECISIONS.md`, `docs/PROJECT_CONTEXT.md`, or a focused checklist so future work did not need to rediscover the same context.

## Challenges And Solutions

| Challenge | Solution |
| --- | --- |
| Rendering and gameplay were initially coupled. | Moved simulation into plain-data state and replayable events. |
| Online controls felt delayed. | Added local prediction, authoritative event reconciliation, opponent interpolation, and network diagnostics. |
| WebSocket snapshots could erase predicted shots. | Held safety snapshots briefly after local serve/hit predictions until reliable events arrived. |
| P2P was useful for same-city casual play but unsafe for ranked. | Kept host-authoritative P2P query-gated and preserved server-routed rooms as the stable baseline. |
| Rallies risked becoming endless. | Tuned paddle physicality, late spin, bot offense, and added balance verification. |
| Low FPS could make gameplay run in slow motion. | Reworked the browser loop to catch up with bounded fixed-step simulation and expose overload metrics. |
| Glass visuals could become blurry. | Separated intended atmosphere from render-resolution issues and kept glow as impact feedback, not baseline haze. |
| Browser WebRTC tests can be flaky in headless environments. | Added a verify-only PeerConnection factory to test app behavior deterministically without changing production runtime. |

## Evidence In The Repository

- Architecture and durable project context: `docs/PROJECT_CONTEXT.md`.
- Decision log: `docs/DECISIONS.md` and `decisions.md`.
- Multiplayer roadmap and completion status: `docs/MULTIPLAYER_REMAINING_WORK.md`.
- Deployment instructions: `docs/DEPLOYMENT.md`.
- Network manual test script: `docs/NETWORK_FEEL_MANUAL_TEST.md`.
- Verification commands: `package.json`.
- Demo walkthrough: `docs/DEMO_WALKTHROUGH.md`.

## Remaining Submission Notes

- A recorded demo video is intentionally not included in this repository artifact.
- Public HTTPS/WSS deployment should be smoke-tested with `npm run smoke:public` before final submission.
- If progression work is still in progress at submission time, present it honestly as either shipped UI or active follow-up work, not as a hidden feature.
