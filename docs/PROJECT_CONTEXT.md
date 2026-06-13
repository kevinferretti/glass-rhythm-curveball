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
* The bot remains deterministic and tick-based through `GameSimulation.createBotInput(tick)`, which keeps practice mode available while matching the future server-authoritative input shape.
* `npm run verify:simulation` compiles only the shared game modules into a temporary Node/CommonJS output under `artifacts/sim-check` and runs a deterministic replay comparison across two simulations.
* Online multiplayer is opt-in with `?online=1` or `?room=CODE`.
  * `npm run server` starts a Node/WebSocket server on `/multiplayer` and defaults to port 8787.
  * Rooms are two-player and use short lobby codes; the first player creates the room and the second joins by opening the URL containing the `room` parameter.
  * The server runs the authoritative `GameSimulation` at 120 Hz. It sends reliable authoritative simulation events with the post-event model/tick/server time, streams paddle-only samples at 30 Hz, and broadcasts full model snapshots at 15 Hz as a safety net.
  * Online paddle movement is validated on the server: target coordinates are clamped to the arena and authoritative online paddles are capped at `multiplayer.maxPaddleSpeed`. The browser predictor applies the same cap so normal play does not constantly reconcile.
  * Room membership is resumable. `roomCreated`, `roomJoined`, and `roomResumed` carry per-player reconnect tokens; the browser stores them in `localStorage`, automatically sends `resumeRoom` after a transient close, and the server keeps a disconnected slot reserved for `multiplayer.reconnectGraceMs` before converting it to a permanent leave.
  * The protocol already separates `reliable` and `unreliableSequenced` channels in the envelope shape, even though both are carried over WebSocket for now. This preserves the WebTransport/datagram-ready boundary without requiring WebTransport as the default transport.
  * Player 0 is canonical near wall (`-z`), player 1 is canonical far wall (`+z`). The browser localizes camera side, pointer wall, HUD labels, scores, and win/loss text instead of forking simulation state.
  * The browser online client now advances local prediction every fixed tick instead of rendering direct snapshots:
    * Local paddle input is applied immediately and sent at 60 Hz, with action presses sent immediately.
    * Opponent paddle motion is rendered through an adaptive interpolation buffer fed by 30 Hz server paddle samples.
    * Ping/pong clock sync estimates the current server tick so authoritative event/snapshot models can be fast-forwarded to the client's predicted present.
    * Authoritative serve/hit events reconcile the model, re-simulate from the server tick through stored local input history, suppress duplicated predicted visual events, and blend small ball presentation corrections over roughly 120 ms.
    * Full safety snapshots are held briefly after a local serve/hit prediction so they cannot erase the immediate local response before the reliable authoritative event arrives.
  * The browser debug hook includes online state when multiplayer is active: room code, readiness, connection status, RTT/jitter estimates, interpolation delay, predicted tick, buffered remote samples, and reconnect attempts.
* `npm run verify:multiplayer` starts the real room server in-process, connects two WebSocket clients, creates/joins a room, sends input, asserts authoritative serve events plus synchronized snapshots, verifies impossible paddle targets are clamped/speed-capped, and checks that a disconnected player can resume the original slot.
