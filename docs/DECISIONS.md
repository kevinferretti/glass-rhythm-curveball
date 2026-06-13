# Decisions

Durable decision log for project design choices.

## Decision Log

* Split the browser prototype into focused modules instead of continuing to grow a monolithic `src/main.ts`.
  The current boundary keeps `main.ts` as bootstrap/timing, places game rules in `src/game/`, Three.js ownership in `src/rendering/`, pointer adaptation in `src/input/`, HUD DOM updates in `src/ui/`, and Playwright-facing debug state in `src/debug/`.
* Keep the first architecture pass behavior-preserving.
  That pass intentionally left the simulation on Three.js vector types so it could reduce coupling without forcing a large model rewrite.
* Move the simulation to plain-data, headless state before adding online multiplayer.
  Server-authoritative multiplayer needs the Node server and browser client to run the same rules without Three.js meshes or render callbacks. `src/game/state.ts` and `src/game/vector.ts` now define that shared model, `GameSimulation.updateFixed()` consumes explicit per-player input structs, and visual effects are emitted as `SimulationEvent` records that clients can replay or suppress during fast-forward/correction flows.
* Keep the local bot as a deterministic tick-based input producer instead of a wall-clock side path.
  Practice mode still works, but the bot now uses the same input channel as a future remote player. This makes deterministic replay verification and server-side simulation simpler.
* Support a solo online bot room for network-feel testing.
  `createBotRoom` claims player 1 with the deterministic server-side bot while the browser remains player 0 over WebSocket. This exercises the same authoritative event, snapshot, interpolation, and reconciliation paths as online multiplayer without needing a second human client.
* Implement the first online milestone as server-authoritative WebSocket rooms.
  The Node server in `server/` runs the shared `GameSimulation` at 120 Hz, accepts two players per lobby code, queues input action presses for one authoritative tick, and sends reliable simulation events. This got end-to-end online play working before the later smoothness layer added interpolation, hit fast-forward, correction blending, high-rate paddle samples, and lower-rate safety snapshots.
* Keep the transport protocol channel-aware and pursue WebRTC P2P direct rooms as the next transport path.
  `src/multiplayer/protocol.ts` wraps every message in a channel-aware envelope with `reliable` and `unreliableSequenced` channels. The current WebSocket adapter maps both channels onto TCP and stays available as the existing server-routed mode. Because expected early players are likely same-city, WebRTC DataChannel direct rooms are now the preferred next transport implementation for casual/private play; WebTransport remains a later server-authoritative datagram path if server-routed transport becomes the bottleneck.
* Start P2P work with room-scoped signaling before adding browser DataChannels.
  The room server relays reliable `p2pSignal` payloads for WebRTC offer, answer, ICE candidate, and peer-ready state between the two connected human slots in an existing room. Signaling stays out of solo bot rooms, which return `p2p_unavailable`, so the current server-authoritative bot and comparison flows remain explicit instead of pretending a direct peer exists.
* Keep the first browser WebRTC adapter isolated from gameplay integration.
  `PeerConnectionAdapter` creates the ordered `reliable` DataChannel and unordered/no-retransmit `unreliableSequenced` DataChannel, handles offer/answer/ICE/peer-ready signaling, and routes protocol envelopes. It remains a transport primitive rather than owning gameplay rules, so room authority can evolve without entangling WebRTC setup code with simulation code.
* Make the first direct room host-authoritative and query-gated.
  `?p2p=1` keeps server-routed rooms as the default while letting direct-room testing reuse the existing authoritative event, paddle sample, snapshot, prediction, and reconciliation model quickly. Player 0 acts as the direct host authority after DataChannels are ready; player 1 sends input over the unreliable/sequenced channel and consumes host `ServerMessage` envelopes over the P2P channels. The WebSocket room still handles setup, signaling, ping, reconnect reservation, and lifecycle. After both clients send `p2pDirectReady`, the server broadcasts `p2pDirectStarted` and stops simulating gameplay for that room instead of running a redundant authority path.
* Keep simulation canonical and localize only browser boundaries for player 2.
  Player 0 remains the `-z` paddle and player 1 remains the `+z` paddle on both server and clients. The second browser switches camera side, pointer wall, HUD score order, labels, and win/loss text locally, avoiding duplicated or mirrored simulation rules.
* Move online feel from snapshot streaming to local prediction plus authoritative reconciliation.
  The browser now advances the shared simulation locally for instant paddle/serve/hit response, streams inputs to the server, interpolates opponent paddle samples through an adaptive buffer, and treats low-rate full snapshots as correction data. Reliable server events carry the post-event model and timing so clients can reset to the authoritative hit/serve state, fast-forward through stored local inputs, suppress duplicate predicted visual effects, and blend small ball presentation corrections instead of rubber-banding. Safety snapshots are briefly held after local serve/hit predictions so they do not erase local responsiveness while the authoritative event is in flight.
* Keep network diagnostics opt-in through `?netdebug=1`.
  Manual multiplayer tuning needs visibility into RTT, jitter, interpolation delay, correction sizes, and reconciliation counters during real play, but those values are not part of the normal game HUD. A query-gated overlay reads the same `OnlineGameClient` diagnostics exposed to `window.__curveballDebug`, so testers can gather feel data without changing the default presentation.
* Separate high-rate paddle samples from full safety snapshots.
  The server sends paddle-only samples at 30 Hz for opponent interpolation and full model snapshots at 15 Hz for drift recovery. This keeps the WebSocket implementation smooth now while matching the eventual WebTransport shape: unreliable/sequenced datagrams for paddle samples and reliable messages for room, score, serve, and hit events.
* Harden online rooms with resumable player slots instead of treating every close as a final leave.
  Each claimed room slot gets a server-generated reconnect token. Browsers store the token by room/server URL and send `resumeRoom` after reloads or transient socket closes; the server pauses the room while a player is disconnected, broadcasts `playerDisconnected`, reserves the slot for `multiplayer.reconnectGraceMs`, and resumes the authoritative tick loop when both players are connected again.
* Make paddle physicality a shared gameplay rule.
  Local practice, online prediction, server authority, and deterministic bots all move paddles through the same bounded movement path. Default local movement uses `paddles.maxSpeed` plus `paddles.maxAcceleration`; online human authority uses a tuned `28` max speed and `520` max acceleration for a slightly faster-than-practice response without returning to near-teleport validation caps. Online practice and future ranked human paddles intentionally share the same frozen config profile to preserve muscle memory and avoid preemptive ranked-only physics. Solo online bot rooms preserve the deterministic bot's own caps so bot-room feel tests compare online local control against the same opponent profile as practice mode.
* Keep opponent interpolation delay bounded by sample cadence and measured jitter.
  The online client computes opponent delay from the 30 Hz paddle sample cadence, estimated one-way latency, RTT jitter, and paddle-sample jitter. Low-latency paths clamp near two samples, nominal VPS-like conditions stay under 100 ms, and noisy paths cap at 150 ms so remote paddles do not trail excessively while still preserving enough buffer to hide ordinary sample jitter.
* Keep ball correction blending short and snap miss-sized divergence.
  Reconciliation now decays visual ball offsets with an adaptive 75-160 ms blend: small corrections clear quickly, larger but still playable corrections get a slightly longer fade, and corrections above `2.25` arena units hard-snap. That threshold is near paddle scale, so the client does not hide real hit/miss disagreement behind rubber-band presentation.
* Use smoothed recent swipe as the launch source for serves and rally hits.
  Pointer events do not arrive at the 120 Hz simulation rate, so single-tick paddle velocity is not a reliable input for spin. `PaddleState.recentSwipe` now attacks toward meaningful paddle motion and decays when motion stops; both serve and rally launch paths read that same signal so flicks remain readable without making rally spin depend on event timing.
* Add a deterministic balance harness before deeper competitive tuning.
  `npm run verify:balance` runs bot-vs-bot matches and a 30 second perfect-tracking probe, then fails if rally lengths drift back toward infinite defense. The default run is intentionally shorter for local iteration, while `BALANCE_MATCHES=1000` supports deeper audit runs.
* Use a fixed non-default Vite port for remote development.
  The dev and preview scripts bind to `0.0.0.0:5187` with `--strictPort` so the shared remote URL is predictable. If the port is unavailable, startup fails visibly instead of Vite silently moving to another port that the user cannot reach.
* Make rhythm audio an event-stream consumer rather than a simulation dependency.
  `RhythmAudio` lives outside the game rules and reads replayable `SimulationEvent` records plus current state. This keeps Web Audio browser-policy handling, mute persistence, beat quantization, and generated synth voices out of deterministic simulation code while keeping audio cues aligned with serves, hits, bounces, scores, and match end events.
* Emit full wall-bounce impact coordinates from physics.
  The collision helper already owns the clamped wall position, so `wallBounce` events now carry `x/y/z` instead of only depth. Rendering can place rings on the struck wall plane and audio can pan wall cues without duplicating collision inference in presentation layers.
* Use generated scene lighting assets for the glass pass.
  The project now creates its environment/background and atmospheric panes procedurally in `GameScene` instead of adding image assets. This keeps the prototype self-contained while giving glass materials real reflection/refraction content and making the background visible inside the WebGL scene.
* Keep juice effects presentation-only and event-driven.
  Ribbon trails, short visual impact hold, ball squash/stretch, camera punch, score-slam HUD classes, and mobile vibration are driven by simulation events or state but do not feed back into gameplay. This preserves deterministic replay behavior while making impacts more readable.
* Keep fixed-step simulation tied to real elapsed time with a bounded catch-up budget.
  The browser loop no longer clamps every slow frame to 0.05s because that made low frame rates play in slow motion. It now accepts up to 1.5s of elapsed time per frame, processes up to 180 fixed steps, reports dropped overload time in debug state, and preserves a small residual rather than letting the accumulator grow without bound.
* Verify render motion with cumulative path distance instead of net depth delta.
  Net z movement can be small after a bounce even when the ball traveled at full speed. The render probe now reads cumulative ball travel from the debug snapshot and requires meaningful path distance, which catches slow-motion artifacts without failing legitimate bounce timing.
