# Project Context

Durable project knowledge for future contributors and agents.

## Notes

* Runtime code is organized around explicit ownership boundaries:
  * `src/main.ts` is the composition root and fixed-step animation loop only.
  * `src/game/` owns game simulation, scoring, serve flow, bot prediction, and reusable physics helpers.
  * `src/rendering/` owns Three.js scene construction, materials, trails, pulses, responsive camera framing, and screen-space projection helpers.
  * `src/input/` owns browser pointer mapping into arena coordinates.
  * `src/multiplayer/` owns shared network protocol definitions and the browser online client adapter.
  * `src/ui/` owns DOM HUD presentation.
  * `src/debug/` owns the browser debug snapshot consumed by Playwright render verification.
  * `server/` owns the authoritative WebSocket room server.
* The simulation is now headless and render-agnostic:
  * `src/game/state.ts` defines plain-data paddle, ball, game state, input, and simulation event types.
  * `src/game/vector.ts` provides the small vector math needed by the sim without importing Three.js.
  * `GameSimulation.updateFixed()` consumes per-player `PlayerInput` structs and emits replayable `SimulationEvent` records instead of invoking render callbacks.
  * `GameScene` owns only visual objects and consumes simulation state/events for mesh updates, pulses, and trail clearing.
  * Wall-bounce events include clamped `x/y/z` impact coordinates, allowing render and audio consumers to place feedback at the real collision point while keeping collision logic in `src/game/physics.ts`.
* Procedural rhythm audio is owned by `src/audio/RhythmAudio.ts`.
  * It consumes the same `SimulationEvent` stream as rendering for quantized serve, paddle-hit, wall-bounce, score, and match-end cues.
  * The music bed is generated with Web Audio nodes, resumes only after a user gesture, persists mute state in local storage, and exposes a compact HUD toggle.
  * Rally count adds audio layers, while ball depth/spin/pace drive the bed filter so the "Rhythm" identity is gameplay-reactive rather than a static loop.
* The current glass/impact presentation pass is render-owned:
  * `GameScene` generates a procedural equirectangular environment/background texture and assigns it to `scene.environment` for glass materials.
  * Atmospheric cyan/amber panes, environment intensity on glass walls/paddles/ball, pooled trail/wave/ribbon geometry, visual impact hold, ball squash/stretch, camera punch, score-slam HUD classes, impact-position wall rings, and mobile vibration hooks are presentation-only effects driven by simulation state/events.
  * `cameraRig` contains durable framing ratios only. `GameScene` derives and owns runtime `cameraHomeZ`, so camera punch and local-player mirroring do not mutate config.
  * Render quality caps mobile-like DPR at 1.5, caps desktop at 2, and adaptively steps renderer/composer pixel ratio down after sustained slow frames and back up after sustained recovery. `GameScene.getDebugState()` exposes the current pixel ratio and cap for render verification.
  * `#game` sets `touch-action: none` so browser gestures do not consume paddle drags on touch devices.
* The browser fixed-step loop catches up to real elapsed time with a bounded budget instead of clamping all slow frames to 0.05s.
  * `src/main.ts` caps a single catch-up frame at 1.5s and processes at most 180 fixed steps before retaining only a small residual, which keeps low frame rates from turning into permanent slow motion while still avoiding an unbounded spiral.
  * When the document is hidden, the loop clears accumulated time, suppresses fixed-step catch-up, cancels active pointer gestures, and resets the previous frame timestamp on resume. This prevents tab-out from replaying stale inputs or simulating a large burst when the tab becomes visible again.
  * The debug snapshot exposes timing overload counts, dropped time, last frame/simulated durations, fixed steps, and cumulative ball path travel.
  * `npm run verify:render` uses cumulative ball path travel rather than net z displacement, so bounces do not mask real movement and tiny slow-motion drift no longer passes.
* Paddle control is a shared gameplay rule, not a browser-only presentation detail.
  * `paddles.maxSpeed` and `paddles.maxAcceleration` define the default physical paddle response for local play.
  * `PlayerInput.maxSpeed` and `PlayerInput.maxAcceleration` can cap or tune specific controllers, including online authority and deterministic bots.
  * `PaddleState.recentSwipe` is the shared smoothed velocity signal for both serves and rally hits, so rally spin does not depend on one 120 Hz tick lining up with a pointer event.
  * Touch control queues serve actions on touch release instead of touch press, allowing touch flicks to build `recentSwipe` before the serve. Mouse and pen clicks still queue the action on press.
* Ball spin has two deterministic channels:
  * `BallState.spin` is the readable early curve channel and decays as before.
  * `BallState.lateSpin` is set only by faster swipes, applies a delayed curve envelope, decays separately, and is included in snapshots/events so local, server-authoritative, and P2P prediction stay aligned.
  * Wall bounds transform both spin channels, and bot trajectory prediction replays both channels.
* Match-ending rules are explicit in `src/game/matchRules.ts`.
  * Casual play currently uses first-to-7 win-by-1 to preserve existing behavior.
  * `gameplay.match.rankedWinBy` records the intended ranked win-by-2 setting for the future ranked rules pass without changing current casual/private multiplayer rooms.
  * The HUD reads `matchRuleLabel()` rather than hard-coding the score target.
* Default gameplay pace is owned by `physics.baseSpeed` in `src/config.ts`, and `createBallState()` copies it into the serializable ball model.
* Local practice automatically lets the bot serve after `gameplay.autoBotServeDelaySeconds` when the bot is the serving side. This is a local practice presentation/control behavior; authoritative online bot rooms already queue server-side bot serve input inside the room tick loop.
* The bot remains deterministic and tick-based through `GameSimulation.createBotInput(tick, player)`, which keeps practice mode available while matching the future server-authoritative input shape. The optional player argument lets headless probes run mirrored bot-vs-bot matches.
  * Bot wall-intersection prediction is cached by shot id and invalidated on reset, serve, paddle hit, or authoritative snapshot replacement, avoiding a 320-step trajectory replay every fixed tick during the same incoming shot.
  * Bot profile config exposes named striker/counter personality settings. The current default uses the striker profile symmetrically for mirrored balance, aiming returns away from the opponent with a deliberate spin lane rather than only centering on the predicted impact.
* `npm run verify:simulation` compiles only the shared game modules into a temporary Node/CommonJS output under `artifacts/sim-check` and runs a deterministic replay comparison across two simulations.
* `npm run verify:physics` runs focused helper and shared-behavior assertions for wall bounds, corner response, serve/rally launch spin, and deterministic bot prediction without adding a separate test framework.
* `npm run verify:balance` runs a headless competitive-core check: bot-vs-bot rally distribution plus a 30 second perfect-tracking probe. The default is 120 matches for local speed; set `BALANCE_MATCHES=1000` for the deeper audit run.
* Online multiplayer is opt-in with `?online=1`, `?room=CODE`, or `?bot=1`.
  * `npm run server` starts a Node/WebSocket server on `/multiplayer` and defaults to port 8787.
  * Rooms are two-player and use short lobby codes; the first player creates the room and the second joins by opening the URL containing the `room` parameter.
  * Solo online bot rooms use `?online=1&bot=1`. The browser is still player 0 over WebSocket, while slot 1 is claimed by the server-side deterministic bot and driven through the same authoritative `GameSimulation` path.
  * The server runs the authoritative `GameSimulation` at 120 Hz. It sends reliable authoritative simulation events with the post-event model/tick/server time, streams paddle-only samples at 30 Hz, and broadcasts full model snapshots at 15 Hz as a safety net.
  * Online paddle movement is validated on the server: target coordinates are clamped to the arena and authoritative online human paddles use `multiplayer.onlinePracticePaddle` (`28` max speed, `520` max acceleration) through the same physical movement path as prediction. `multiplayer.rankedPaddle` points to the same frozen profile, so online practice and future ranked human control stay identical until measured play justifies a split.
  * The tuned online human profile settles slightly faster than local practice mode but is bounded by `npm run verify:multiplayer` so it cannot drift back to near-teleport movement.
  * Solo online bot rooms preserve the deterministic bot's own practice-mode movement caps instead of applying the human online caps, keeping `?online=1&bot=1` useful for comparing local online control against local practice.
  * Room membership is resumable. `roomCreated`, `roomJoined`, and `roomResumed` carry per-player reconnect tokens; the browser stores them in `localStorage`, automatically sends `resumeRoom` after a transient close, and the server keeps a disconnected slot reserved for `multiplayer.reconnectGraceMs` before converting it to a permanent leave.
  * The protocol already separates `reliable` and `unreliableSequenced` channels in the envelope shape, even though both are carried over WebSocket for now. This preserves the boundary needed for WebRTC DataChannel direct rooms next and a possible later WebTransport server-authoritative adapter.
  * The room server now supports the first P2P setup primitive through reliable `p2pSignal` messages. It validates and relays WebRTC offer, answer, ICE candidate, and peer-ready signals only between connected human slots in the same room; solo bot rooms reject signaling with `p2p_unavailable`.
  * `src/multiplayer/PeerConnectionAdapter.ts` owns the browser WebRTC connection primitive for future direct rooms. Offerer peers create two DataChannels: ordered `reliable` for authoritative events/control messages and unordered `unreliableSequenced` with `maxRetransmits: 0` for paddle/input samples. The adapter emits and accepts the shared `p2pSignal` payloads, reports peer-ready state once both channels are open, routes protocol envelopes, and drops stale unreliable packets.
  * `?p2p=1` enables the first host-authoritative WebRTC direct room prototype for human two-player rooms. WebSocket room creation/join/resume and signaling still happen first; once both DataChannels are ready, player 0 becomes the direct host authority and player 1 becomes the predicted guest.
    * Browser direct rooms use `multiplayer.p2p.peerConnection` as the central `RTCPeerConnection` configuration. The default config includes a public STUN server for same-city NAT traversal, plus shared negotiation timeout and stats sampling intervals.
    * The P2P host advances the shared `GameSimulation` locally with its own input plus the latest validated peer input, sends reliable authoritative event messages, and sends unreliable/sequenced paddle samples and safety snapshots at the same cadences as the WebSocket server.
    * The P2P guest reuses the existing prediction, authoritative event reconciliation, snapshot hold, opponent interpolation, and ball-correction paths by consuming the same `ServerMessage` shapes over DataChannels.
    * After each browser sends `p2pDirectReady`, the server waits for both connected human slots, broadcasts `p2pDirectStarted`, stops the authoritative tick loop for that room, and ignores later WebSocket gameplay input. It still handles room lifecycle, ping, reconnect reservation, and P2P signaling while direct authority is active. The server-routed mode remains the default unless `?p2p=1` is present.
    * If direct setup fails before direct authority starts, the browser marks the route as direct-connection-failed and exposes retry plus server-routed actions in the HUD. Fallback after direct authority has already started is intentionally not offered yet because the server does not receive fresh direct-host state; reconnect/renegotiation remains explicit remaining work.
    * `src/multiplayer/inputSanitization.ts` and `src/multiplayer/serialization.ts` are shared by the WebSocket room server and the P2P host so target clamping, one-shot action queuing, online paddle caps, and protocol snapshots stay aligned.
  * Player 0 is canonical near wall (`-z`), player 1 is canonical far wall (`+z`). The browser localizes camera side, pointer wall, HUD labels, scores, and win/loss text instead of forking simulation state.
  * The browser online client now advances local prediction every fixed tick instead of rendering direct snapshots:
    * Local paddle input is applied immediately and sent at 60 Hz, with action presses sent immediately.
    * Opponent paddle motion is rendered through an adaptive interpolation buffer fed by 30 Hz server paddle samples. The delay policy lives in `src/multiplayer/interpolation.ts`: low-latency paths clamp near two samples, nominal VPS-like conditions stay under 100 ms, and noisy paths cap at 150 ms.
    * Ping/pong clock sync estimates the current server tick so authoritative event/snapshot models can be fast-forwarded to the client's predicted present.
    * Authoritative serve/hit events reconcile the model, re-simulate from the server tick through stored local input history, suppress duplicated predicted visual events, and blend small ball presentation corrections with an adaptive 75-160 ms visual offset.
    * Ball correction hard-snaps once reconciliation exceeds `2.25` arena units, keeping paddle-width or larger divergence visible as a real correction instead of masking it with a long rubber-band blend.
    * Full safety snapshots are held briefly after a local serve/hit prediction so they cannot erase the immediate local response before the reliable authoritative event arrives.
  * The browser debug hook includes online state when multiplayer is active: room code, readiness, connection status, RTT/jitter estimates, interpolation delay, predicted tick, buffered remote samples, reconnect attempts, correction magnitudes, held snapshot counts, stale packet counts, and duplicate predicted-event suppression counts.
  * `?netdebug=1` enables an in-game network debug overlay for manual online testing. It reads the same online diagnostics as `window.__curveballDebug` and keeps room code, RTT, jitter, interpolation delay, sample buffers, correction sizes, and reconciliation counters visible without opening the browser console.
  * The network debug overlay now includes the active route (`server-routed`, `server-signaling`, `p2p-host`, or `p2p-guest`), current P2P negotiation status, WebRTC selected candidate-pair RTT, and P2P packet jitter derived from DataChannel envelope timing.
  * Normal online HUD now includes a compact connection route panel. Server-routed play shows its route, `?p2p=1` setup shows negotiation state, direct rooms show host/guest state, and direct setup failure exposes retry/server-routed actions.
  * The in-game online panel is now the primary entry point for multiplayer while preserving query-param deep links. It can create server-routed rooms, join by room code, create online bot rooms, create direct/P2P setup rooms, show the active room code/status, copy a human-room invite link, and intentionally leave by sending `leaveRoom` before returning to local practice.
  * Explicit rematch messages preserve connected room slots. Server-routed rooms use `requestRematch` from clients, broadcast `rematchRequested`, and send `rematchStarted` with a reset model/events once both human slots are ready; online bot rooms treat the bot as ready immediately. Direct P2P rooms use the same message shapes over the reliable DataChannel, with the host-authoritative peer resetting and broadcasting the rematch state.
  * The multiplayer server now has production-oriented guardrails:
    * `ALLOWED_ORIGINS` gates browser WebSocket origins for `/multiplayer`.
    * `MAX_MESSAGE_BYTES`, `CLIENT_MESSAGE_LIMIT`, `ROOM_ATTEMPT_LIMIT`, and `SIGNALING_MESSAGE_LIMIT` cap payload size, total message rate, room attempt rate, and P2P signaling bursts.
    * Server WebSocket ping/pong heartbeat terminates stale connections, idle unaffiliated clients are closed, abandoned waiting rooms and finished rooms expire, and every room has a max lifetime.
    * `/healthz` returns aggregate metrics only: active rooms, connected clients, bot rooms, P2P rooms, reconnects, room errors, signaling count, rate-limit drops, average reported RTT, and shutdown notices.
    * Shutdown sends `serverShutdown` before closing sockets so browsers show a visible server-shutdown state.
  * Anonymous session and match identity now exist at the protocol layer:
    * Each WebSocket connection receives an `anon_*` `sessionId` in `hello`.
    * Each room receives a server-generated `match_*` match ID, and server-routed rematches rotate to a new match ID.
    * Match-end summaries append to `MATCH_RESULTS_PATH` with mode, winner, score, match ID, and audit summary.
  * Server-side abuse/fairness audit data is room-owned. The server counts impossible targets, action spam, stale sequenced inputs, suspicious packets, max paddle speed, and max paddle acceleration. Rooms keep a rolling deterministic input/event replay and persist suspicious replay JSON under `SUSPICIOUS_REPLAY_DIR` when suspicious matches finish.
  * Match presentation is transport-agnostic. The browser tracks total hits, longest rally, match duration, match point, and final summary/share text from simulation events, so server-routed and direct P2P rooms can reuse the same HUD behavior.
  * P2P PeerConnection creation is deferred until `roomReady` or incoming signaling, not `roomCreated`, so a lone host cannot emit `peerReady` before a guest slot exists. The online client also re-announces local peer readiness after offer/answer handling if DataChannels are already open, making peer-ready signaling idempotent across setup ordering.
  * Ranked P2P rollback, lockstep, server-referee, and automatic fallback remain deferred to the explicit evaluation steps in `docs/MULTIPLAYER_REMAINING_WORK.md`. The current app keeps casual/private host-authoritative P2P query-gated and preserves server-routed rooms as a manual mode.
* `HudPresenter` owns match presentation: match-point status, local bot serve countdown copy, final score summary, total hits, longest rally, duration, and the copy-result button state.
* `npm run verify:multiplayer:browser` starts the real room server and a Vite app, then drives Chromium with Playwright through browser-level multiplayer flows: two isolated browser contexts create/join a real WebSocket room, host reload resumes the original slot from localStorage while the guest returns to ready, the in-game online menu creates/joins/leaves a room and exposes copy/leave controls, the online menu creates bot and direct/P2P setup rooms, a stale `?online=1&bot=1` URL recovers into a fresh bot room and serves, local predicted paddle movement starts within a few browser frames after pointer movement, player 2 labels/serve hint/far-wall pointer mapping are verified, a verify-only delayed WebSocket wrapper proves snapshots are held after local serve prediction until the authoritative serve event reconciles, a deterministic verify-mode PeerConnection factory opens both direct DataChannels and verifies P2P host/guest route activation plus close handling, and a stuck verify-mode PeerConnection verifies direct-connection-failed UI with retry/server-routed actions.
  * The deterministic PeerConnection factory is injected only through `window.__curveballPeerConnectionFactory` while `?verify=1` is present. Normal runtime still constructs native `RTCPeerConnection` with the configured STUN settings.
* `npm run verify:multiplayer` starts the real room server in-process, connects WebSocket clients, creates/joins a room, verifies P2P signaling relay and bot-room signaling rejection, sends input, asserts authoritative serve events plus synchronized snapshots, verifies that confirmed P2P direct rooms stop server gameplay output while preserving signaling relay, verifies the online paddle step response stays close to practice without becoming near-teleport movement, verifies online practice and ranked paddle profiles are intentionally identical, verifies the opponent interpolation delay and ball-correction profiles, verifies normal input moves toward its target under the speed cap, verifies impossible paddle targets are clamped/speed-capped, checks that a disconnected player can resume the original slot, and verifies the solo online bot-room path.
* `npm run verify:p2p` exercises the browser `PeerConnectionAdapter` with fake RTCPeerConnection/DataChannel primitives, covering offer/answer/ICE signaling, channel creation options, peer-ready signaling, selected candidate-pair RTT parsing, envelope routing, and stale unreliable packet rejection. It also verifies the host-authoritative P2P room core emits a direct `roomReady`, reliable serve events, unreliable paddle samples, and unreliable snapshots at the expected cadences.
* The Vite dev and preview servers intentionally bind to `0.0.0.0:5187` with `--strictPort` so the remote Tailscale URL stays stable and does not silently drift when other Vite apps occupy the default `5173` range.
* Production deployment direction is documented in `docs/DEPLOYMENT.md`: serve the Vite `dist/` output through static hosting or a reverse proxy, run `npm start` as the separate multiplayer/health process, forward `/multiplayer` WebSocket upgrades and `/healthz`, set `VITE_MULTIPLAYER_URL` for the client default, and verify deployed environments with `npm run smoke:public`.
