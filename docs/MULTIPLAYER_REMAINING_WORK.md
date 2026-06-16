# Multiplayer Remaining Work

Progress checklist for taking multiplayer from the current playable prototype to a production-ready ranked foundation.

## Current Baseline

- [x] Headless shared simulation with plain-data game state.
- [x] Fixed-tick `PlayerInput` path for local player, bot, browser prediction, and server authority.
- [x] Replayable simulation events instead of render callbacks.
- [x] Server-authoritative WebSocket rooms.
- [x] Short lobby codes for create/join.
- [x] Canonical simulation with player 2 localized in browser camera/HUD/input boundaries.
- [x] Reliable authoritative events for serve, hit, score, reset, and match end.
- [x] Paddle-only samples at 30 Hz.
- [x] Full snapshots at 15 Hz for drift recovery.
- [x] Browser local prediction.
- [x] Opponent interpolation buffer.
- [x] Ping/pong clock sync.
- [x] Authoritative event fast-forward reconciliation.
- [x] Ball correction blending.
- [x] Duplicate predicted-event suppression.
- [x] Snapshot hold after local serve/hit prediction.
- [x] Reconnect tokens and short resumable room slots.
- [x] Server-side input target clamping.
- [x] Shared paddle movement physicality and online validation caps.
- [x] Solo online bot rooms with `?online=1&bot=1`.
- [x] Protocol-level multiplayer verification.
- [x] Deterministic simulation verification.
- [x] Balance harness for bot-vs-bot and perfect-tracking probes.
- [x] Room-scoped WebRTC signaling relay for future P2P casual rooms.
- [x] Browser PeerConnection adapter for reliable and unreliable DataChannels.
- [x] Query-gated host-authoritative WebRTC direct room prototype with player 0 as host.
- [x] Signaling-only server mode after both P2P peers confirm direct readiness.
- [x] Default STUN-backed P2P configuration, visible route UI, retryable direct-setup failure state, and P2P RTT/jitter diagnostics.
- [x] In-game online menu for server rooms, quick match, online bot rooms, direct room setup, invite copying, explicit leave, and rematch requests.
- [x] Server-owned ranked profile tokens, ranked matchmaking queue, ranked room mode, and persisted rating records.
- [x] Ranked rooms remain server-authoritative and reject P2P signaling/direct readiness.
- [x] In-game server-ranked leaderboard.
  The HUD `LADDER` action opens a roomless server ladder mode, requests sorted server-owned ranked profiles, and marks the viewer row when the local opaque ranked token matches.

## Known Issues From Manual Testing

- [x] Local online paddle initially felt slow to start moving.
  Fixed by moving online control to shared paddle physicality instead of the old low `24` speed cap.
- [ ] Re-test local paddle feel over the public VPS after the latest cap/physicality changes.
- [ ] Record whether remaining roughness is local paddle feel, opponent paddle jitter, ball correction, missed hit feel, room flow, or server deployment instability.
- [x] Add in-game or debug-panel visibility for the existing network metrics so manual testers do not need the browser console.
- [ ] Measure whether same-city players get materially better direct-path latency than the VPS path.

## Recommended Order

### 1. Network Feel And Diagnostics

- [x] Add a lightweight network debug overlay gated by a query param such as `?netdebug=1`.
- [x] Show RTT, RTT jitter, paddle sample jitter, interpolation delay, predicted tick, remote sample count, correction distance, reconnect attempts, and room code.
- [x] Log or surface ball correction magnitude when authoritative events/snapshots reconcile.
- [x] Add counters for held snapshots, ignored stale packets, and duplicate predicted event suppression.
- [x] Add a simple manual test script for solo bot mode: open URL, serve, move aggressively, observe debug values, note feel.
  See `docs/NETWORK_FEEL_MANUAL_TEST.md`.
- [x] Tune online paddle response using solo bot mode until local control feels close to practice mode.
  Human online paddles now use the shared Flash-style `responseRate` profile with no human max-speed cap, while solo online bot rooms keep the deterministic bot's own target-speed and acceleration profile. `npm run verify:multiplayer` guards the online step response against becoming slower than practice or drifting away from the original Curve Ball 100 ms follow curve.
- [x] Tune opponent interpolation delay bounds after local control feels right.
  Opponent interpolation now uses explicit bounds: about two 30 Hz samples for low-latency paths, a nominal VPS profile under 100 ms, and a 150 ms cap for noisy paths. `npm run verify:multiplayer` guards the delay profile.
- [x] Tune correction blending duration and hard-snap threshold after measuring real correction sizes.
  Ball correction now uses an adaptive 75-160 ms visual blend based on correction size, and corrections above `1.46` arena units hard-snap instead of hiding miss-sized divergence. `npm run verify:multiplayer` guards the policy against returning to the previous large threshold.
- [x] Decide whether online practice and ranked should use identical paddle physicality.
  Online practice and future ranked human paddles intentionally share the same frozen profile: the Flash-style human `responseRate` with no max-speed cap. `npm run verify:multiplayer` fails if those profiles split before measured play justifies a separate ranked tuning pass.
- [x] Compare WebSocket server RTT against WebRTC candidate-pair RTT once P2P exists.
  `?netdebug=1` now shows the existing WebSocket/server RTT beside WebRTC selected candidate-pair RTT and P2P packet jitter. Same-city public measurement still needs a manual test run.

### 2. WebRTC P2P Direct Room Prototype

- [x] Keep the existing WebSocket server-authoritative mode working because it already exists and is useful for bot rooms and comparison testing.
  `npm run verify:multiplayer` still exercises create, join, authoritative serve, validation, reconnect, and solo bot rooms after adding signaling.
- [x] Add signaling messages to the room server for WebRTC offer, answer, ICE candidates, and peer-ready state.
  The shared protocol now has a reliable `p2pSignal` payload. The room server validates and relays offer, answer, ICE candidate, and peer-ready signals between connected human slots, while bot rooms return `p2p_unavailable`.
- [x] Add a browser `PeerConnection` adapter that creates two data channels: reliable ordered events and unreliable/sequenced paddle/input samples.
  `src/multiplayer/PeerConnectionAdapter.ts` creates an ordered `reliable` channel and an unordered, no-retransmit `unreliableSequenced` channel, emits/accepts signaling payloads, reports peer-ready state, and routes protocol envelopes. `npm run verify:p2p` covers the adapter with fake browser primitives.
- [x] Start with a host-authoritative P2P room so we can reuse the current prediction, event, snapshot, and reconciliation model quickly.
  `?p2p=1` now negotiates DataChannels through the existing room signaling path. Player 0 becomes the direct host authority, player 1 sends input samples over the unreliable/sequenced DataChannel, and the host sends reliable authoritative events plus unreliable paddle samples/snapshots using the existing reconciliation message shapes.
- [x] Add a `?p2p=1` or explicit UI option for direct casual rooms.
  The direct path is intentionally query-gated while server-routed rooms remain the default.
- [x] Use the server only for room setup/signaling in P2P rooms after both peers connect.
  P2P clients now send `p2pDirectReady` after their DataChannels are ready. The room server waits for both connected human slots, sends `p2pDirectStarted`, stops the authoritative tick loop, ignores later WebSocket gameplay input for that room, and continues to handle room lifecycle, ping, and P2P signaling. `npm run verify:multiplayer` guards that one peer alone cannot stop server authority and that signaling still relays after direct mode starts.
- [x] Add STUN configuration for direct same-city NAT traversal.
  Direct rooms now pass the shared `multiplayer.p2p.peerConnection` config into `RTCPeerConnection`, with a default public STUN server and central timeout/stat intervals.
- [x] If direct setup fails, show a clear direct-connection-failed state and let the user retry or manually choose the existing server-routed mode.
  Browser P2P negotiation now times out into a visible direct-connection-failed route panel with `RETRY DIRECT` and `SERVER ROUTED` actions. The server-routed action is intentionally available during setup/failure before direct authority starts; post-direct disconnect recovery still requires the explicit reconnect/renegotiation work below.
- [x] Defer TURN until we measure direct connection failure rates.
- [x] Show whether the current match is server-routed or P2P direct.
  Normal online HUD now includes a compact route panel showing server-routed, P2P setup, direct P2P host, or direct P2P guest state.
- [x] Measure P2P RTT and packet jitter separately from signaling/server RTT.
  The browser samples WebRTC selected candidate-pair RTT through `getStats()` and derives P2P packet jitter from DataChannel envelope timing. The network debug overlay shows both separately from WebSocket RTT/jitter.
- [x] Keep P2P casual/private for now.
  Direct rooms remain opt-in behind `?p2p=1`; server-routed rooms and bot rooms remain the default.
- [x] After host-authoritative P2P works, evaluate whether lockstep/rollback is worth the extra complexity.
  Current decision: keep casual/private P2P host-authoritative and defer lockstep/rollback or server-referee work until direct-path measurements show a ranked-safe latency win.

### 3. Browser-Level Multiplayer Tests

- [x] Add Playwright coverage for two real browser clients creating and joining a room.
  `npm run verify:multiplayer:browser` starts a real room server plus Vite app and drives two isolated Chromium browser contexts through create/join/readiness.
- [x] Add Playwright coverage for `?online=1&bot=1` solo bot room creation and serve.
  The browser harness verifies stale bot-room URL recovery into a fresh bot room and confirms serving produces gameplay movement.
- [x] Add browser coverage for P2P signaling setup.
  The browser harness uses a verify-mode PeerConnection factory to deterministically exercise the app's signaling/readiness path in Chromium without depending on headless WebRTC NAT behavior.
- [x] Add browser coverage for P2P data channel open/close.
  The deterministic browser PeerConnection opens both `reliable` and `unreliableSequenced` DataChannels, verifies direct host/guest route activation, then closes the guest and verifies host direct mode exits.
- [x] Add browser coverage for direct-connection-failed state.
  The same harness injects a stuck PeerConnection, waits for the direct setup timeout, and verifies the retry plus server-routed actions are visible while the server-routed room remains playable.
- [x] Add browser test for player 2 mirrored camera, pointer wall, score labels, and serve hints.
  The browser harness verifies player 2 assignment, localized labels/scores, opponent-serving hint, and far-wall pointer mapping through the debug input boundary.
- [x] Add browser test for reconnect/resume after page reload.
  `npm run verify:multiplayer:browser` now reloads the host page inside the same browser context, verifies localStorage-backed resume into the original room, and confirms the guest returns to ready state.
- [x] Add browser test for stale bot-room URL recovery.
  Covered by `npm run verify:multiplayer:browser` through `?online=1&bot=1&room=ZZZZZ` recovery into a fresh bot room.
- [x] Add browser test that local predicted paddle movement starts immediately after pointer movement.
  The browser harness now samples local paddle and target movement after a few animation frames in a real solo online bot room.
- [x] Add browser test that authoritative snapshots do not erase local serve/hit response during the snapshot hold window.
  The browser harness now uses a verify-only WebSocket wrapper to delay authoritative serve/hit events while allowing snapshots through, then verifies the hold counter advances without erasing local serve motion.

### 4. Online UX

- [x] Replace query-param-only flow with an in-game online menu.
  Query params still work for direct links and tests, but the default HUD now exposes online controls without manually editing the URL.
- [x] Add create room, join room, and play bot online actions.
  The browser harness verifies create/join through HUD controls plus the online bot action.
- [x] Add server-ranked matchmaking action.
  The HUD `RANKED` action starts `?ranked=1`, sends only an opaque local profile token to the server, and displays the server-owned rating/tier snapshot in the ladder panel.
- [x] Add server-ranked leaderboard action.
  The HUD `LADDER` action starts `?ladder=1` without creating a match room and renders the server-owned ranked table from `rankedLeaderboard`.
- [x] Add create direct/P2P room action once the prototype works.
  The HUD has a direct-room action that starts `?p2p=1`; browser coverage verifies the route enters P2P setup.
- [x] Add copy invite link button.
- [x] Add visible room code.
- [x] Add visible connection route: server-routed or direct P2P.
- [x] Add connecting, waiting for opponent, joining, reconnecting, opponent reconnecting, opponent left, and protocol mismatch states.
  Online status continues to surface through the HUD/serve hint and now also appears beside the room code in the online panel.
- [x] Add user-facing errors for room not found, room full, resume denied, and server unavailable.
  Server error messages and connection failures are surfaced as visible online status text instead of console-only failures.
- [x] Add user-facing error for P2P negotiation failure.
- [x] Add a rematch button after match end.
  Server-routed rooms coordinate both human slots before restarting; online bot rooms start immediately after the human requests; direct P2P rooms use the host-authoritative peer channel.
- [x] Add a leave room button that intentionally exits instead of relying on socket close.
  The client sends an explicit `leaveRoom` protocol message before returning to local practice.
- [x] Add a clear distinction between local practice bot and online server bot.

### 5. Match Lifecycle Rules

- [x] Decide what happens when reconnect grace expires: forfeit, room close, or return to waiting state.
  Established two-human server-routed matches become a forfeit win for the remaining player when reconnect grace expires; inactive rooms convert the slot to a permanent leave and continue waiting or cleanup.
- [x] Implement explicit forfeit behavior if a player leaves during a match.
  Intentional `leaveRoom` during an active two-human server-routed match broadcasts a `matchEnd` event with `reason: "forfeit"`, records the result, then reports the leaving slot.
- [x] Add rematch flow that preserves both connected slots.
  `requestRematch`, `rematchRequested`, and `rematchStarted` keep room slots intact and reset the shared simulation only after the required participants request a rematch.
- [x] For initial P2P rooms, require renegotiation through signaling after a disconnect.
  Direct P2P clients close their peer connection on disconnect, send readiness false, resume through the WebSocket room, and renegotiate fresh DataChannels through signaling; browser coverage verifies the route returns to direct after reload.
- [x] Add room cleanup policy for abandoned waiting rooms.
  Waiting rooms close after `WAITING_ROOM_TIMEOUT_MS`.
- [x] Add room cleanup policy for finished matches.
  Finished rooms close after `FINISHED_ROOM_TIMEOUT_MS` unless a rematch starts.
- [x] Add server-side max room lifetime.
  Rooms close after `MAX_ROOM_LIFETIME_MS`.
- [x] Add server-side idle timeout for clients that connect but never create/join/resume.
  Idle unaffiliated clients close after `IDLE_CLIENT_TIMEOUT_MS`.
- [x] Decide whether score resets on reconnect after match end.
  Reconnect resumes the finished model and score; only an explicit rematch rotates the match ID and resets the score.

### 6. Server Hardening

- [x] Add request origin checks for WebSocket upgrades.
  `ALLOWED_ORIGINS` restricts browser origins for `/multiplayer`.
- [x] Add message size limit.
  `MAX_MESSAGE_BYTES` configures the WebSocket payload cap and oversized-message rejection.
- [x] Add per-client message rate limits.
- [x] Add room creation and room join attempt rate limits.
- [x] Add signaling-specific rate limits for offers, answers, and ICE candidates.
- [x] Add connection heartbeat/ping timeout on the server side.
- [x] Add structured server logs for room lifecycle, disconnects, reconnects, protocol errors, and rate-limit drops.
- [x] Add structured server logs for P2P signaling state and negotiation failures.
- [x] Add basic metrics: active rooms, connected clients, bot rooms, P2P rooms, reconnects, room errors, average RTT if reported by clients.
  `/healthz` now returns aggregate safe metrics, and clients report their current RTT in ping messages.
- [x] Add process-level graceful shutdown that notifies connected clients.
  Shutdown sends `serverShutdown` before closing sockets.
- [x] Add server config docs for `HOST`, `PORT`, and deployment environment variables.
  See `docs/DEPLOYMENT.md`.
- [x] Add health endpoint detail that does not leak sensitive room/client data.

### 7. Production Deployment

- [ ] Put the app behind a real HTTPS/WSS endpoint instead of raw dev servers.
- [x] Configure reverse proxy for static app and `/multiplayer` WebSocket upgrades.
  `docs/DEPLOYMENT.md` documents the Nginx shape for static `dist/`, `/healthz`, and `/multiplayer` upgrades.
- [x] Add process supervision for the multiplayer server.
  `docs/DEPLOYMENT.md` documents running `npm start` under a platform supervisor.
- [x] Add deploy/start scripts that do not depend on Vite dev server.
  `npm start` runs the multiplayer server in production mode without Vite.
- [x] Decide whether production serves a Vite build from Node, a static host, or a reverse proxy.
  Production direction is static `dist/` served by static hosting or reverse proxy, with the Node process handling multiplayer/health.
- [x] Add environment-specific multiplayer URL discovery.
  The client now honors `VITE_MULTIPLAYER_URL` when `?ws=` is absent.
- [x] Add CORS/origin policy for production domains.
  `ALLOWED_ORIGINS` provides the production WebSocket origin policy.
- [x] Add smoke-check script for public app URL plus WebSocket health.
  `npm run smoke:public` checks `APP_URL`, `HEALTH_URL`, and `WS_URL`.
- [x] Document public test URLs and expected ports.
- [x] Document STUN configuration and direct-connection-failed behavior.
  See the P2P prototype notes above: STUN lives in `multiplayer.p2p.peerConnection`; setup failures expose retry/server-routed actions before direct authority starts.

### 8. Abuse And Fairness

- [x] Keep target clamping and stale sequenced input rejection.
  Protocol verification now also asserts impossible targets are counted by the server audit path.
- [x] Validate action press frequency to prevent serve/restart spam.
  Server input handling drops action presses that arrive inside `ACTION_PRESS_MIN_INTERVAL_TICKS` and counts them as suspicious.
- [x] Add server-side impossible-input counters.
- [x] Decide acceptable online paddle response separately for casual, bot test, and ranked.
  Human casual/private and future ranked currently share the frozen Flash-style response profile; online bot rooms keep the deterministic bot profile for comparison testing.
- [x] Consider separating movement responsiveness from spin generation, so responsive control does not create exploit-level spin.
  Current decision: keep one smoothed `recentSwipe` signal but rely on `physics.maxSwipeForSpin` and spin-power ramps to cap spin independently from online paddle responsiveness; split the paths only if audits or public tests show exploit-level spin.
- [x] Add server-side match audit summary: max paddle speed observed, max acceleration observed, correction count, suspicious packet count.
  The audit summary records max paddle speed/acceleration, impossible targets, action spam, stale inputs, and suspicious packet counts. Client-side correction counts remain visible through browser diagnostics rather than server authority.
- [x] Add deterministic replay capture for suspicious matches.
  Rooms retain a rolling authoritative input/event replay and persist it under `SUSPICIOUS_REPLAY_DIR` when the match audit is suspicious.
- [x] Treat host-authoritative P2P as casual/private until host advantage and cheat risks are addressed.
- [x] Defer ranked P2P anti-cheat/referee design until the casual P2P prototype proves the latency win.
- [x] Decide whether ranked needs stronger anti-cheat before public release.
  Yes. Ranked should stay server-authoritative or gain a referee/rollback design before public release; host-authoritative P2P remains casual/private until latency, host-advantage, and cheat-risk measurements justify more work.

### 9. Transport Roadmap

- [x] Keep protocol channel-aware with `reliable` and `unreliableSequenced` envelopes.
- [x] Keep WebSocket server-authoritative rooms working as the existing baseline.
- [x] Make WebRTC P2P direct rooms the next transport implementation path for casual/private same-city play.
  The direct-room path landed behind `?p2p=1`, pauses server authority after direct readiness, exposes failure UX and metrics, uses STUN config, and has browser-level coverage.
- [ ] Add a thin transport adapter interface around the current browser WebSocket implementation if it starts leaking into game code.
- [x] Prototype WebRTC DataChannels before WebTransport because same-city direct routing is now a product goal.
- [x] Use reliable ordered DataChannels for authoritative events and unreliable/sequenced DataChannels for paddle/input samples.
- [x] Preserve a later WebTransport path for server-authoritative datagrams if P2P is not usable for ranked.
- [x] Do not build automatic transport fallback yet; direct P2P failure should produce a clear retry/manual-server-mode choice.

### 10. Ranked Foundation

- [x] Add account identity or anonymous session identity.
  The server assigns each WebSocket connection an anonymous `anon_*` session ID in `hello`.
- [x] Add matchmaking queue after lobby-code play is solid.
  The HUD `MATCH` action and `?match=1` URL path queue casual quick-match clients, pair the first two waiting humans into a normal server-routed room, and reuse existing roomCreated/roomJoined/roomReady lifecycle messages.
- [x] Add server-owned ranked profile identity.
  Ranked clients use `joinRanked` with an optional opaque server-issued profile token. The browser stores only the token; the server persists profile/rating records under `RANKED_PROFILES_PATH`.
- [x] Add server-owned ranked matchmaking queue.
  Ranked matchmaking is separate from casual quick match, creates rooms with mode `ranked`, rejects direct room-code joins, and keeps gameplay authority on the WebSocket server.
- [x] Add authoritative ranked rating updates.
  Ranked results are applied by the server after authoritative `matchEnd` or ranked forfeit events, then sent back as `rankedResult` messages with rating delta and tier snapshot.
- [x] Add public server-ranked ladder.
  `requestRankedLeaderboard` returns sorted persisted ranked profile snapshots and an optional viewer profile id for HUD highlighting.
- [x] Add persistent match result recording.
  Match-end summaries append to `MATCH_RESULTS_PATH` as JSONL with match ID, score, mode, end reason, winner, and audit summary.
- [x] Add ranked scoring rules, including whether matches require win-by-2.
  `src/game/matchRules.ts` owns first-to/win-by logic, casual defaults remain first-to-7 win-by-1, and `gameplay.match.rankedWinBy` records the future ranked win-by-2 setting.
- [x] Add server-authoritative match IDs.
  Rooms receive `match_*` IDs from the server, and rematches rotate to a new match ID.
- [x] Add reconnect rules specific to ranked.
  Ranked rooms reuse the existing reconnect token reservation and forfeit-on-grace-expiry behavior, while the ranked profile token is restored from the server-side room slot on resume.
- [ ] Add abuse reporting or match replay export if ranked becomes public.

## Suggested Milestones

### Milestone A: Feel Tuning

- [x] Network debug overlay exists.
- [ ] Solo online bot mode is comfortable enough for repeated manual testing.
- [ ] Local online paddle response feels close to local practice.
- [x] Correction sizes are visible and usually small.
- [ ] Remaining roughness is categorized with evidence.

### Milestone B: P2P Direct Room Prototype

- [x] Signaling messages exist.
- [x] Two browsers can negotiate a WebRTC connection.
- [x] Reliable and unreliable DataChannels open.
- [x] A host-authoritative direct room can serve, rally, score, and rematch.
- [x] Debug overlay shows server RTT and P2P RTT separately.
- [x] P2P negotiation failure shows a clear retry/manual-server-mode state.

### Milestone C: Browser Confidence

- [x] Two-browser create/join test passes.
- [x] Solo online bot browser test passes.
- [x] P2P direct room browser test passes.
- [x] Reconnect/reload browser test passes.
- [x] Player 2 mirror test passes.
- [x] Prediction/snapshot-hold behavior has browser coverage.

### Milestone D: Playable Public Test

- [x] In-game online menu exists.
- [x] Invite link flow is usable.
- [x] Direct/P2P room flow is usable.
- [x] Reconnect/opponent-left states are understandable.
- [ ] Raw dev-server testing is replaced by WSS deployment.
- [x] Server has basic logs, limits, health, and process supervision.

### Milestone E: Ranked-Ready Direction

- [x] Match lifecycle rules are explicit.
- [x] Abuse/fairness counters exist.
- [x] Persistent match IDs/results exist.
- [x] Ranked reconnect/forfeit rules exist.
- [ ] P2P ranked decision is based on measured latency wins, host advantage, and cheat risk.
- [ ] WebTransport decision is based on measured server-routed bottlenecks, not speculation.

## Current Manual Test URLs

- Local online bot: `http://localhost:5187/?online=1&bot=1`
- Public online bot, when the VPS dev servers are running: `http://15.204.255.0:5187/?online=1&bot=1&ws=ws%3A%2F%2F15.204.255.0%3A8787%2Fmultiplayer`

## Verification Commands

```bash
npm run build
npm run verify:simulation
npm run verify:balance
npm run verify:p2p
npm run verify:multiplayer
```

With the app server running:

```bash
GAME_URL=http://127.0.0.1:5187 npm run verify:render
```
